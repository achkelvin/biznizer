"use client";

// Orders customers placed on the online store (/shop/<address>). Anyone on the team can confirm
// one: that records a normal sale to the customer, so stock, points and the books follow.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { acceptOnlineOrder, getOnlineOrders, getOnlineSettings, onlineTotals, setOnlineOrderStatus, websiteOrderTotal, type OnlineOrder, type OnlineOrderStatus, type OnlineStoreSettings } from "@/lib/online-store/repository";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { whatsappLink } from "@/lib/whatsapp";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50";

type Filter = OnlineOrderStatus | "all";

export default function OnlineOrdersPage() {
  const { formatMoney, formatDate, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [orders, setOrders] = useState<OnlineOrder[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [online, setOnline] = useState<OnlineStoreSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<Filter>("new");
  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const [declining, setDeclining] = useState<{ orderId: string; reason: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading orders...", "Memuat pesanan..."));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, storeSettings, onlineSettings] = await Promise.all([getCurrentUserRole(), getOnlineOrders(), getStoreSettings(), getOnlineSettings()]);
      setRole(currentRole);
      setOrders(rows);
      setSettings(storeSettings);
      setOnline(onlineSettings);
      const waiting = rows.filter((order) => order.status === "new").length;
      setStatus(message ?? text(`${waiting} waiting`, `${waiting} menunggu`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load orders.", "Gagal memuat pesanan."));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    // New orders arrive while the page is open: look again every 30 seconds.
    const again = window.setInterval(() => void load(), 30000);
    return () => { window.clearTimeout(first); window.clearInterval(again); };
  }, [load]);

  async function run(working: Text, done: Text, action: () => Promise<unknown>) {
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

  const isManager = role === "owner" || role === "manager";
  const shopName = online?.displayName || t("our shop", "toko kami");
  // Website orders were paid on the website, at prices that already include any PPN.
  const totalsOf = (order: OnlineOrder) => order.source === "website" ? { tax: 0, rounding: 0, deliveryFee: order.deliveryFee, total: websiteOrderTotal(order) } : onlineTotals(order.itemsTotal, settings.taxPct, settings.roundingStep, order.deliveryFee);
  const countOf = (state: OnlineOrderStatus) => orders.filter((order) => order.status === state).length;
  const shown = filter === "all" ? orders : orders.filter((order) => order.status === filter);
  const filters: Array<{ key: Filter; label: string }> = [
    { key: "new", label: t(`Waiting (${countOf("new")})`, `Menunggu (${countOf("new")})`) },
    { key: "accepted", label: t(`Confirmed (${countOf("accepted")})`, `Dikonfirmasi (${countOf("accepted")})`) },
    { key: "completed", label: t("Done", "Selesai") },
    { key: "cancelled", label: t("Turned down", "Ditolak") },
    { key: "all", label: t("All", "Semua") },
  ];
  const statusLabel = (order: OnlineOrder) => {
    if (order.status === "new") return t("Waiting", "Menunggu");
    if (order.status === "accepted") return t("Confirmed", "Dikonfirmasi");
    if (order.status === "completed") return order.fulfilment === "delivery" ? t("Delivered", "Terkirim") : t("Picked up", "Sudah diambil");
    return t("Turned down", "Ditolak");
  };
  // A ready-made WhatsApp message to the customer for where the order is.
  const replyFor = (order: OnlineOrder) => {
    const items = order.items.map((item) => `${item.quantity}x ${item.productName}`).join(", ");
    const total = formatMoney(totalsOf(order).total);
    if (order.status === "new") return t(`Hi ${order.customerName}, thank you for your order ${order.number} at ${shopName} (${items}, ${total}).`, `Halo ${order.customerName}, terima kasih atas pesanan ${order.number} di ${shopName} (${items}, ${total}).`);
    if (order.status === "accepted") return order.fulfilment === "delivery" ? t(`Hi ${order.customerName}, your order ${order.number} is confirmed and will be sent soon.`, `Halo ${order.customerName}, pesanan ${order.number} sudah dikonfirmasi dan akan segera dikirim.`) : t(`Hi ${order.customerName}, your order ${order.number} is ready to pick up.`, `Halo ${order.customerName}, pesanan ${order.number} sudah siap diambil.`);
    return t(`Hi ${order.customerName}, about your order ${order.number}:`, `Halo ${order.customerName}, mengenai pesanan ${order.number}:`);
  };

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Online orders", "Pesanan online")} subtitle={t("Orders from your online store", "Pesanan dari toko online Anda")} right={isManager ? <Link className="secondary-btn px-3 py-2 text-xs" href="/online-store">{t("Store settings", "Pengaturan toko")}</Link> : undefined} />

      <div className="mx-auto max-w-5xl p-4 sm:p-10">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm text-muted">{t("Sell", "Jual")}</p>
            <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Online orders", "Pesanan online")}</h2>
          </div>
          <div className="flex items-center gap-2">
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            <button className="secondary-btn px-3 py-2 text-xs" disabled={isSaving} onClick={() => void load()} type="button">{t("Refresh", "Muat ulang")}</button>
          </div>
        </div>
        <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("Confirming an order records it as a sale to the customer (added from their WhatsApp number if they are new): stock at the main shop goes down and they earn points.", "Mengonfirmasi pesanan mencatatnya sebagai penjualan ke pelanggan (ditambahkan dari nomor WhatsApp jika baru): stok toko utama berkurang dan pelanggan mendapat poin.")}{" "}
          {online?.deliveryFee ? t("The delivery fee on an order is added to its sale.", "Ongkir pada pesanan ikut ditambahkan ke penjualannya.") : t("Agree any delivery cost with them first.", "Sepakati dulu ongkos kirim dengan pelanggan.")}</p>

        {loaded && isManager && !online?.enabled ? (
          <p className="mb-5 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">
            {online ? t("The online store is switched off, so no new orders come in. ", "Toko online sedang nonaktif, jadi tidak ada pesanan baru. ") : t("The online store is not set up yet. ", "Toko online belum diatur. ")}
            <Link className="font-semibold underline" href="/online-store">{online ? t("Switch it on", "Aktifkan") : t("Set it up", "Atur sekarang")}</Link>
          </p>
        ) : null}

        <div className="segmented mb-5 flex flex-wrap text-sm" role="group" aria-label={t("Show orders", "Tampilkan pesanan")}>
          {filters.map((row) => <button aria-pressed={filter === row.key} className="flex-1 whitespace-nowrap px-3 py-2" key={row.key} onClick={() => setFilter(row.key)} type="button">{row.label}</button>)}
        </div>

        <div className="space-y-4">
          {shown.length === 0 ? (
            <p className="surface p-8 text-sm text-muted">{!loaded ? t("Loading...", "Memuat...") : filter === "new" ? t("No orders waiting. New ones show up here by themselves.", "Tidak ada pesanan menunggu. Pesanan baru muncul di sini dengan sendirinya.") : t("No orders here.", "Tidak ada pesanan di sini.")}</p>
          ) : shown.map((order) => {
            const totals = totalsOf(order);
            const method = methods[order.id] ?? "transfer";
            return (
              <article className="surface p-4 sm:p-5" key={order.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{order.number} · {order.customerName}</p>
                    <p className="mt-1 text-xs text-muted">{formatDate(order.createdAt)} · +{order.customerPhone} · {order.fulfilment === "delivery" ? t("Delivery", "Dikirim") : t("Pickup", "Ambil sendiri")}</p>
                    {order.source === "website" ? <p className="mt-1 text-xs font-semibold text-success">{t("Paid on the website", "Dibayar di situs web")}{order.paymentMethod ? ` · ${paymentLabel(order.paymentMethod)}` : ""}</p> : null}
                  </div>
                  <span className={`pill text-xs ${order.status === "new" ? "bg-brand-soft text-brand-strong" : order.status === "cancelled" ? "bg-white/70 text-muted" : "bg-success-soft text-success"}`}>{statusLabel(order)}</span>
                </div>

                {order.fulfilment === "delivery" && order.address ? <p className="mt-3 whitespace-pre-line rounded-xl bg-white/60 px-3 py-2 text-sm"><span className="font-semibold">{t("Deliver to: ", "Kirim ke: ")}</span>{order.address}</p> : null}
                {order.note ? <p className="mt-2 text-sm text-muted">{t("Note", "Catatan")}: {order.note}</p> : null}
                {order.status === "new" && order.holdReason ? <p className="mt-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-brand-strong"><span className="font-semibold">{t("Not recorded yet: ", "Belum dicatat: ")}</span>{order.holdReason}</p> : null}

                <ul className="mt-3 divide-y divide-ink/10 text-sm">
                  {order.items.map((item, index) => (
                    <li className="flex justify-between gap-3 py-2" key={`${item.productId ?? item.productName}-${index}`}>
                      <span className="min-w-0">
                        {item.quantity} × {item.productName}
                        {item.promoName ? <span className="ml-1 text-xs font-semibold text-success">{item.promoName}</span> : null}
                        {item.productId ? null : order.source === "website" ? <span className="ml-1 text-xs font-semibold text-brand-strong">{t(`(no product has SKU ${item.sku ?? ""})`, `(tidak ada produk dengan SKU ${item.sku ?? ""})`)}</span> : <span className="ml-1 text-xs font-semibold text-brand-strong">{t("(product deleted)", "(produk dihapus)")}</span>}
                      </span>
                      <span className={`shrink-0 ${item.unitPrice === 0 ? "font-semibold text-success" : ""}`}>{item.unitPrice === 0 ? t("Free", "Gratis") : formatMoney(item.quantity * item.unitPrice)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-right text-sm">
                  {totals.tax ? <span className="text-muted">{t(`incl. tax ${formatMoney(totals.tax)} · `, `termasuk pajak ${formatMoney(totals.tax)} · `)}</span> : null}
                  {order.discount ? <span className="text-muted">{t(`discount ${formatMoney(order.discount)} · `, `diskon ${formatMoney(order.discount)} · `)}</span> : null}
                  {totals.deliveryFee ? <span className="text-muted">{t(`delivery ${formatMoney(totals.deliveryFee)} · `, `ongkir ${formatMoney(totals.deliveryFee)} · `)}</span> : null}
                  <span className="font-semibold">{t("Total", "Total")} {formatMoney(totals.total)}</span>
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ink/10 pt-4">
                  <a className={`${rowActionClass} border border-ink/10 bg-white/70 text-ink hover:bg-white`} href={whatsappLink(order.customerPhone, replyFor(order))} rel="noopener noreferrer" target="_blank">{t("WhatsApp the customer", "WhatsApp pelanggan")}</a>
                  {order.status === "new" && declining?.orderId === order.id ? (
                    <form className="flex min-w-0 flex-1 flex-wrap items-center gap-2" onSubmit={(event) => {
                      event.preventDefault();
                      void run(text("Turning it down...", "Menolak pesanan..."), text(`${order.number} turned down`, `${order.number} ditolak`), () => setOnlineOrderStatus(order.id, "cancelled", declining.reason)).then((ok) => { if (ok) setDeclining(null); });
                    }}>
                      <label className="sr-only" htmlFor={`reason-${order.id}`}>{t("Reason", "Alasan")}</label>
                      <input autoFocus className="field min-w-0 flex-1 px-2 py-1.5 text-sm outline-none" id={`reason-${order.id}`} maxLength={300} placeholder={t("Reason the customer will see (optional)", "Alasan yang dilihat pelanggan (opsional)")} value={declining.reason} onChange={(event) => setDeclining({ ...declining, reason: event.target.value })} />
                      <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} type="submit">{t("Turn down", "Tolak")}</button>
                      <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setDeclining(null)} type="button">{t("Cancel", "Batal")}</button>
                    </form>
                  ) : order.status === "new" && order.source === "website" ? (
                    <>
                      {/* Already paid on the website: Confirm records it the website's way, once the reason above is fixed. */}
                      <button className={`${rowActionClass} bg-ink text-white hover:bg-brand-strong`} disabled={isSaving} onClick={() => void run(text("Recording...", "Mencatat..."), text(`${order.number} recorded as a sale`, `${order.number} dicatat sebagai penjualan`), () => acceptOnlineOrder(order.id, true, order.paymentMethod ?? "other"))} type="button">{t("Confirm", "Konfirmasi")}</button>
                      <button className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} disabled={isSaving} onClick={() => setDeclining({ orderId: order.id, reason: "" })} type="button">{t("Turn down", "Tolak")}</button>
                    </>
                  ) : order.status === "new" ? (
                    <>
                      <label className="sr-only" htmlFor={`method-${order.id}`}>{t("Paid by", "Dibayar dengan")}</label>
                      <select className="field px-2 py-1.5 text-xs outline-none" id={`method-${order.id}`} value={method} onChange={(event) => setMethods({ ...methods, [order.id]: event.target.value as PaymentMethod })}>
                        {PAYMENT_METHODS.map((option) => <option key={option} value={option}>{paymentLabel(option)}</option>)}
                      </select>
                      <button className={`${rowActionClass} bg-ink text-white hover:bg-brand-strong`} disabled={isSaving} onClick={() => void run(text("Confirming...", "Mengonfirmasi..."), text(`${order.number} confirmed and paid`, `${order.number} dikonfirmasi dan lunas`), () => acceptOnlineOrder(order.id, true, method))} type="button">{t("Confirm, paid", "Konfirmasi, lunas")}</button>
                      <button className={`${rowActionClass} bg-brand-soft text-brand-strong hover:bg-white`} disabled={isSaving} onClick={() => void run(text("Confirming...", "Mengonfirmasi..."), text(`${order.number} confirmed; the customer pays later`, `${order.number} dikonfirmasi; pelanggan bayar nanti`), () => acceptOnlineOrder(order.id, false, method))} type="button">{t("Confirm, pay later", "Konfirmasi, bayar nanti")}</button>
                      <button className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} disabled={isSaving} onClick={() => setDeclining({ orderId: order.id, reason: "" })} type="button">{t("Turn down", "Tolak")}</button>
                    </>
                  ) : null}
                  {order.status === "accepted" ? (
                    <button className={`${rowActionClass} bg-ink text-white hover:bg-brand-strong`} disabled={isSaving} onClick={() => void run(text("Saving...", "Menyimpan..."), text(`${order.number} done`, `${order.number} selesai`), () => setOnlineOrderStatus(order.id, "completed"))} type="button">{order.fulfilment === "delivery" ? t("Mark delivered", "Tandai terkirim") : t("Mark picked up", "Tandai sudah diambil")}</button>
                  ) : null}
                  {order.saleId ? <Link className={`${rowActionClass} text-ink underline-offset-2 hover:underline`} href={`/sales/${order.saleId}`}>{t("Open the sale", "Buka penjualan")}</Link> : null}
                  {order.status === "cancelled" && order.cancelReason ? <span className="text-xs text-muted">{t("Reason", "Alasan")}: {order.cancelReason}</span> : null}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </main>
  );
}
