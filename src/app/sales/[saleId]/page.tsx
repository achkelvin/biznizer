"use client";

import { FormEvent, use, useCallback, useEffect, useState } from "react";
import Link from "next/link";

import { getSalePayments, recordSalePayment } from "@/lib/debts/repository";
import { getDeviceLocationId } from "@/lib/locations/repository";
import { getSaleDetail, type SaleDetail } from "@/lib/sales/history";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import type { SalePayment } from "@/lib/shifts/repository";
import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { whatsappLink, whatsappNumber } from "@/lib/whatsapp";

export default function SaleDetailPage({ params }: { params: Promise<{ saleId: string }> }) {
  const { saleId } = use(params);
  const { currency, formatMoney, formatDate, parseInput, paymentLabel, t, tx } = useLocale();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [payments, setPayments] = useState<SalePayment[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [paying, setPaying] = useState<{ amount: string; method: PaymentMethod } | null>(null);
  const [payStatus, setPayStatus] = useState<Text | null>(null);
  const [status, setStatus] = useState<Text>(text("Loading receipt...", "Memuat struk..."));

  const load = useCallback(async () => {
    try {
      const [record, paymentRows, storeSettings] = await Promise.all([getSaleDetail(saleId), getSalePayments(saleId), getStoreSettings()]);
      setSale(record);
      setPayments(paymentRows);
      setSettings(storeSettings);
      setStatus(record ? text("Completed sale", "Penjualan selesai") : text("Sale not found", "Penjualan tidak ditemukan"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load sale.", "Gagal memuat penjualan."));
    }
  }, [saleId]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  async function handlePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paying) return;
    try {
      await recordSalePayment(saleId, parseInput(paying.amount), paying.method, getDeviceLocationId());
      setPaying(null);
      setPayStatus(text("Payment recorded", "Pembayaran tercatat"));
      await load();
    } catch (error) {
      setPayStatus(error instanceof Error ? text(error.message) : text("Could not record the payment.", "Gagal mencatat pembayaran."));
    }
  }

  const nav = <AppNav title={t("Sale receipt", "Struk penjualan")} right={<Link className="nav-link" href="/sales">← {t("Sales history", "Riwayat penjualan")}</Link>} />;

  if (!sale) {
    return <main className="min-h-full min-w-0 flex-1 text-ink">{nav}<div className="mx-auto max-w-2xl p-6 sm:p-10"><p className="text-sm text-muted">{tx(status)}</p></div></main>;
  }

  const discount = sale.discount ?? 0;
  const pointsDiscount = sale.pointsDiscount ?? 0;
  const voucherDiscount = sale.voucherDiscount ?? 0;
  const stampDiscount = sale.stampDiscount ?? 0;
  const memberDiscount = Math.max(0, discount - pointsDiscount - voucherDiscount - stampDiscount);
  const tax = sale.tax ?? 0;
  const rounding = sale.rounding ?? 0;
  const itemsTotal = sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const paidAmount = sale.paidAmount ?? sale.total;
  const owed = Math.max(0, sale.total - paidAmount);
  const pointsUsedLabel = t(`Points used (${sale.pointsRedeemed ?? 0})`, `Poin dipakai (${sale.pointsRedeemed ?? 0})`);

  // The receipt as plain text, in the current language and currency, for a WhatsApp message.
  const message = [
    t("Receipt", "Struk"),
    formatDate(sale.createdAt),
    sale.customerName ? `${t("Customer", "Pelanggan")}: ${sale.customerName}` : null,
    "",
    ...sale.items.map((item) => `${item.quantity}x ${item.productName}  ${formatMoney(item.quantity * item.unitPrice)}`),
    "",
    discount > 0 || tax > 0 || rounding !== 0 ? `${t("Subtotal", "Subtotal")}: ${formatMoney(itemsTotal)}` : null,
    memberDiscount > 0 ? `${t("Member discount", "Diskon member")}: -${formatMoney(memberDiscount)}` : null,
    voucherDiscount > 0 ? `${t("Voucher", "Voucher")} ${sale.voucherCode ?? ""}: -${formatMoney(voucherDiscount)}` : null,
    stampDiscount > 0 ? `${t("Stamp card", "Kartu stempel")}: -${formatMoney(stampDiscount)}` : null,
    pointsDiscount > 0 ? `${pointsUsedLabel}: -${formatMoney(pointsDiscount)}` : null,
    tax > 0 ? `${t("Tax", "Pajak")}: ${formatMoney(tax)}` : null,
    rounding !== 0 ? `${t("Rounding", "Pembulatan")}: ${rounding > 0 ? "" : "-"}${formatMoney(Math.abs(rounding))}` : null,
    `Total: ${formatMoney(sale.total)}`,
    owed > 0 ? t(`Still to pay: ${formatMoney(owed)}`, `Sisa tagihan: ${formatMoney(owed)}`) : `${t("Paid by", "Dibayar dengan")} ${paymentLabel(sale.paymentMethod)}`,
    sale.pointsEarned ? t(`You earned ${sale.pointsEarned} ${sale.pointsEarned === 1 ? "point" : "points"}.`, `Anda mendapat ${sale.pointsEarned} poin.`) : null,
    sale.stampsEarned ? t(`You earned ${sale.stampsEarned} ${sale.stampsEarned === 1 ? "stamp" : "stamps"}.`, `Anda mendapat ${sale.stampsEarned} stempel.`) : null,
    "",
    settings.receiptFooter || t("Thank you!", "Terima kasih!"),
  ].filter((line) => line !== null).join("\n");
  const phone = whatsappNumber(sale.customerPhone);
  const whatsappHref = whatsappLink(sale.customerPhone, message);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      {nav}
      <div className="mx-auto max-w-2xl p-6 sm:p-10">
        <section className="surface p-6 sm:p-10">
          <div className="flex items-start justify-between gap-4 border-b border-ink/10 pb-6">
            <div>
              <p className="text-sm text-muted">{t("Completed sale", "Penjualan selesai")}</p>
              <p className="mt-2 font-mono text-xs text-muted">{sale.id}</p>
            </div>
            <p className="text-right text-sm text-muted">
              {formatDate(sale.createdAt)}
              <br />
              <span>{owed > 0 ? <strong className="text-brand-strong">{paidAmount > 0 ? t("Partly paid", "Dibayar sebagian") : t("Not paid yet", "Belum dibayar")}</strong> : <>{t("Paid by", "Dibayar dengan")} {paymentLabel(sale.paymentMethod)}</>}</span>
              {sale.customerName ? <><br /><span>{t("Customer", "Pelanggan")}: {sale.customerName}</span></> : null}
            </p>
          </div>

          <div className="py-5">
            {sale.items.map((item, index) => (
              <div className="flex justify-between border-b border-ink/10 py-3 text-sm" key={`${item.productId}-${index}`}>
                <div>
                  <p className="font-semibold">{item.productName}</p>
                  <p className="text-muted">{item.quantity} x {formatMoney(item.unitPrice)}</p>
                </div>
                <span>{formatMoney(item.quantity * item.unitPrice)}</span>
              </div>
            ))}
          </div>

          {discount > 0 || tax > 0 || rounding !== 0 ? (
            <div className="space-y-1 pb-3 text-sm text-muted">
              <div className="flex justify-between"><span>{t("Subtotal", "Subtotal")}</span><span>{formatMoney(itemsTotal)}</span></div>
              {memberDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Member discount", "Diskon member")}</span><span>−{formatMoney(memberDiscount)}</span></div> : null}
              {voucherDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Voucher", "Voucher")} {sale.voucherCode}</span><span>−{formatMoney(voucherDiscount)}</span></div> : null}
              {stampDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Stamp card", "Kartu stempel")}</span><span>−{formatMoney(stampDiscount)}</span></div> : null}
              {pointsDiscount > 0 ? <div className="flex justify-between text-success"><span>{pointsUsedLabel}</span><span>−{formatMoney(pointsDiscount)}</span></div> : null}
              {tax > 0 ? <div className="flex justify-between"><span>{t("Tax", "Pajak")}</span><span>{formatMoney(tax)}</span></div> : null}
              {rounding !== 0 ? <div className="flex justify-between"><span>{t("Rounding", "Pembulatan")}</span><span>{rounding > 0 ? "" : "−"}{formatMoney(Math.abs(rounding))}</span></div> : null}
            </div>
          ) : null}
          <div className="flex justify-between border-t border-ink/10 pt-5 text-xl font-semibold"><span>Total</span><span>{formatMoney(sale.total)}</span></div>
          {sale.pointsEarned || sale.stampsEarned ? <p className="mt-3 text-right text-sm text-muted">{[sale.pointsEarned ? t(`Earned ${sale.pointsEarned} ${sale.pointsEarned === 1 ? "point" : "points"}`, `Dapat ${sale.pointsEarned} poin`) : null, sale.stampsEarned ? t(`${sale.stampsEarned} ${sale.stampsEarned === 1 ? "stamp" : "stamps"}`, `${sale.stampsEarned} stempel`) : null].filter(Boolean).join(" · ")}</p> : null}
          {sale.note ? <p className="mt-4 border-t border-ink/10 pt-4 text-sm text-muted">{t("Note", "Catatan")}: {sale.note}</p> : null}
          {sale.partnerName ? <p className={`${sale.note ? "mt-1" : "mt-4 border-t border-ink/10 pt-4"} text-sm text-muted`}>{t("Partner", "Rekanan")}: {sale.partnerName}</p> : null}
          {sale.locationName ? <p className={`${sale.note || sale.partnerName ? "mt-1" : "mt-4 border-t border-ink/10 pt-4"} text-sm text-muted`}>{t("Sold at", "Dijual di")}: {sale.locationName}</p> : null}

          {payments.length > 0 || owed > 0 ? (
            <div className="mt-5 border-t border-ink/10 pt-4 text-sm">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{t("Payments", "Pembayaran")}</p>
              {payments.map((payment) => <div className="mt-2 flex justify-between" key={payment.id}><span className="text-muted">{formatDate(payment.paidAt)} · {paymentLabel(payment.method)}</span><span>{formatMoney(payment.amount)}</span></div>)}
              {owed > 0 ? <div className="mt-2 flex justify-between font-semibold text-brand-strong"><span>{t("Still to pay", "Sisa tagihan")}{sale.dueOn ? ` · ${t("due", "jatuh tempo")} ${formatDate(`${sale.dueOn}T00:00:00`, { dateStyle: "medium" })}` : ""}</span><span>{formatMoney(owed)}</span></div> : null}
            </div>
          ) : null}
          {settings.receiptFooter ? <p className="mt-6 whitespace-pre-line text-center text-sm text-muted">{settings.receiptFooter}</p> : null}
        </section>

        {owed > 0 ? (
          <div className="no-print mt-4 surface p-4">
            {paying ? (
              <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void handlePayment(event)}>
                <label className="text-xs font-semibold">{t("Amount", "Jumlah")} ({currency})<input autoFocus required className="field mt-1 block w-36 px-2 py-1.5 text-sm outline-none" min="0" step="any" type="number" value={paying.amount} onChange={(event) => setPaying({ ...paying, amount: event.target.value })} /></label>
                <label className="text-xs font-semibold">{t("Method", "Metode")}<select className="field mt-1 block px-2 py-1.5 text-sm outline-none" value={paying.method} onChange={(event) => setPaying({ ...paying, method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
                <button className="primary-btn px-3 py-2 text-xs" type="submit">{t("Save payment", "Simpan pembayaran")}</button>
                <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setPaying(null)} type="button">{t("Cancel", "Batal")}</button>
              </form>
            ) : <button className="primary-btn px-4 py-2.5 text-sm" onClick={() => setPaying({ amount: String(Math.round(owed)), method: "cash" })} type="button">{t("Record a payment", "Catat pembayaran")}</button>}
            {payStatus ? <p aria-live="polite" className="mt-2 text-xs text-muted">{tx(payStatus)}</p> : null}
          </div>
        ) : null}

        <div className="no-print mt-4 flex flex-wrap gap-2">
          <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => window.print()} type="button">{t("Print receipt", "Cetak struk")}</button>
          <a className="primary-btn inline-flex items-center px-4 py-2.5 text-sm" href={whatsappHref} rel="noopener noreferrer" target="_blank">
            {phone && sale.customerName ? t(`Send to ${sale.customerName} on WhatsApp`, `Kirim ke ${sale.customerName} lewat WhatsApp`) : t("Share on WhatsApp", "Bagikan lewat WhatsApp")}
          </a>
        </div>
      </div>
    </main>
  );
}
