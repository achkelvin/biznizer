"use client";

import { FormEvent, use, useCallback, useEffect, useState } from "react";
import Link from "next/link";

import { getSalePayments, recordSalePayment } from "@/lib/debts/repository";
import { getDeviceLocationId } from "@/lib/locations/repository";
import { getSaleDetail, type SaleDetail } from "@/lib/sales/history";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { getSaleReturns, refundLeft, returnableItems, returnSale, suggestedRefund, type SaleReturn } from "@/lib/sales/returns";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import type { SalePayment } from "@/lib/shifts/repository";
import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { whatsappLink, whatsappNumber } from "@/lib/whatsapp";

/** The return being filled in: quantities and the refund are what was typed, in the shown currency. */
type ReturnForm = { quantities: Record<string, string>; refund: string; refundTouched: boolean; method: PaymentMethod; restock: boolean; reason: string };

export default function SaleDetailPage({ params }: { params: Promise<{ saleId: string }> }) {
  const { saleId } = use(params);
  const { currency, convertInput, formatMoney, formatDate, parseInput, paymentLabel, t, tx } = useLocale();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [payments, setPayments] = useState<SalePayment[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [paying, setPaying] = useState<{ amount: string; method: PaymentMethod } | null>(null);
  const [payStatus, setPayStatus] = useState<Text | null>(null);
  const [status, setStatus] = useState<Text>(text("Loading receipt...", "Memuat struk..."));
  const [returns, setReturns] = useState<SaleReturn[]>([]);
  const [role, setRole] = useState<StoreRole | null>(null);
  const [returning, setReturning] = useState<ReturnForm | null>(null);
  const [returnStatus, setReturnStatus] = useState<Text | null>(null);
  const [savingReturn, setSavingReturn] = useState(false);

  const load = useCallback(async () => {
    try {
      const [record, paymentRows, storeSettings, returnRows, currentRole] = await Promise.all([getSaleDetail(saleId), getSalePayments(saleId), getStoreSettings(), getSaleReturns(saleId), getCurrentUserRole().catch(() => null)]);
      setSale(record);
      setPayments(paymentRows);
      setSettings(storeSettings);
      setReturns(returnRows);
      setRole(currentRole);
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
  // Online orders delivered to the customer: the fee is on top of the goods, after tax.
  const deliveryFee = sale.deliveryFee ?? 0;
  const hasBreakdown = discount > 0 || tax > 0 || rounding !== 0 || deliveryFee > 0;
  const itemsTotal = sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const paidAmount = sale.paidAmount ?? sale.total;
  const owed = Math.max(0, sale.total - paidAmount);
  const pointsUsedLabel = t(`Points used (${sale.pointsRedeemed ?? 0})`, `Poin dipakai (${sale.pointsRedeemed ?? 0})`);

  // Returns: what can still come back, and the money still available to give back.
  const returnRows = returnableItems(sale, returns);
  const allReturned = returns.length > 0 && returnRows.every((row) => row.left === 0);
  const leftToRefund = refundLeft(sale, returns);
  const refundedTotal = returns.reduce((sum, row) => sum + row.refund, 0);
  const canReturn = (role === "owner" || role === "manager") && !sale.consignmentId && owed <= 0 && returnRows.some((row) => row.left > 0);
  const returnedItems = (row: SaleReturn) => row.items.map((item) => `${item.quantity}x ${item.productName}`).join(", ");
  // Money typed in the form is in the shown currency; amounts are kept in rupiah.
  const shown = (idrValue: number) => String(Number(convertInput(idrValue).toFixed(currency === "IDR" ? 0 : 2)));
  const goodsValueOf = (form: ReturnForm) => returnRows.reduce((sum, row) => sum + Math.min(row.left, Math.max(0, Math.floor(Number(form.quantities[row.productId]) || 0))) * row.unitPrice, 0);
  const suggested = returning ? suggestedRefund(sale, goodsValueOf(returning), returns) : 0;
  const refundTyped = returning && returning.refund.trim() !== "" ? parseInput(returning.refund) : 0;

  /** Changes the form; until the refund is typed over, it follows the goods chosen. */
  function updateReturning(changes: Partial<ReturnForm>) {
    setReturning((current) => {
      if (!current || !sale) return current;
      const next = { ...current, ...changes };
      if (!next.refundTouched) next.refund = shown(suggestedRefund(sale, goodsValueOf(next), returns));
      return next;
    });
  }

  async function handleReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!returning) return;
    const items = returnRows.map((row) => ({ productId: row.productId, quantity: Number(returning.quantities[row.productId] || 0), left: row.left, name: row.productName })).filter((item) => item.quantity > 0);
    if (items.length === 0) return setReturnStatus(text("Enter how many of an item come back.", "Isi jumlah barang yang dikembalikan."));
    const tooMany = items.find((item) => !Number.isInteger(item.quantity) || item.quantity > item.left);
    if (tooMany) return setReturnStatus(text(`Only ${tooMany.left} of ${tooMany.name} can come back.`, `Hanya ${tooMany.left} ${tooMany.name} yang bisa diretur.`));
    if (!(refundTyped >= 0)) return setReturnStatus(text("The refund cannot be negative.", "Dana yang dikembalikan tidak boleh negatif."));
    if (refundTyped > leftToRefund + 0.5) return setReturnStatus(text(`At most ${formatMoney(leftToRefund)} can be given back.`, `Maksimal ${formatMoney(leftToRefund)} yang bisa dikembalikan.`));
    setSavingReturn(true);
    try {
      const number = await returnSale({ saleId, items: items.map((item) => ({ productId: item.productId, quantity: item.quantity })), refund: refundTyped, refundMethod: returning.method, restock: returning.restock, reason: returning.reason });
      setReturning(null);
      setReturnStatus(text(`Return ${number} saved.`, `Retur ${number} tersimpan.`));
      await load();
    } catch (error) {
      setReturnStatus(error instanceof Error ? text(error.message) : text("Could not save the return.", "Gagal menyimpan retur."));
    } finally {
      setSavingReturn(false);
    }
  }

  // The receipt as plain text, in the current language and currency, for a WhatsApp message.
  const message = [
    t("Receipt", "Struk"),
    formatDate(sale.createdAt),
    sale.customerName ? `${t("Customer", "Pelanggan")}: ${sale.customerName}` : null,
    "",
    ...sale.items.map((item) => `${item.quantity}x ${item.productName}  ${item.unitPrice === 0 ? t("Free", "Gratis") : formatMoney(item.quantity * item.unitPrice)}`),
    "",
    hasBreakdown ? `${t("Subtotal", "Subtotal")}: ${formatMoney(itemsTotal)}` : null,
    memberDiscount > 0 ? `${t("Member discount", "Diskon member")}: -${formatMoney(memberDiscount)}` : null,
    voucherDiscount > 0 ? `${t("Voucher", "Voucher")} ${sale.voucherCode ?? ""}: -${formatMoney(voucherDiscount)}` : null,
    stampDiscount > 0 ? `${t("Stamp card", "Kartu stempel")}: -${formatMoney(stampDiscount)}` : null,
    pointsDiscount > 0 ? `${pointsUsedLabel}: -${formatMoney(pointsDiscount)}` : null,
    tax > 0 ? `${t("Tax", "Pajak")}: ${formatMoney(tax)}` : null,
    rounding !== 0 ? `${t("Rounding", "Pembulatan")}: ${rounding > 0 ? "" : "-"}${formatMoney(Math.abs(rounding))}` : null,
    deliveryFee > 0 ? `${t("Delivery", "Ongkir")}: ${formatMoney(deliveryFee)}` : null,
    `Total: ${formatMoney(sale.total)}`,
    owed > 0 ? t(`Still to pay: ${formatMoney(owed)}`, `Sisa tagihan: ${formatMoney(owed)}`) : `${t("Paid by", "Dibayar dengan")} ${paymentLabel(sale.paymentMethod)}`,
    sale.pointsEarned ? t(`You earned ${sale.pointsEarned} ${sale.pointsEarned === 1 ? "point" : "points"}.`, `Anda mendapat ${sale.pointsEarned} poin.`) : null,
    sale.stampsEarned ? t(`You earned ${sale.stampsEarned} ${sale.stampsEarned === 1 ? "stamp" : "stamps"}.`, `Anda mendapat ${sale.stampsEarned} stempel.`) : null,
    ...returns.map((row) => `${t("Return", "Retur")} ${row.number}: ${returnedItems(row)}${row.refund > 0 ? `  -${formatMoney(row.refund)}` : ""}`),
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
              <p className="text-sm text-muted">{returns.length === 0 ? t("Completed sale", "Penjualan selesai") : allReturned ? t("Completed sale · returned", "Penjualan selesai · diretur") : t("Completed sale · partly returned", "Penjualan selesai · diretur sebagian")}</p>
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
                <span className={item.unitPrice === 0 ? "font-semibold text-success" : undefined}>{item.unitPrice === 0 ? t("Free", "Gratis") : formatMoney(item.quantity * item.unitPrice)}</span>
              </div>
            ))}
          </div>

          {hasBreakdown ? (
            <div className="space-y-1 pb-3 text-sm text-muted">
              <div className="flex justify-between"><span>{t("Subtotal", "Subtotal")}</span><span>{formatMoney(itemsTotal)}</span></div>
              {memberDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Member discount", "Diskon member")}</span><span>−{formatMoney(memberDiscount)}</span></div> : null}
              {voucherDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Voucher", "Voucher")} {sale.voucherCode}</span><span>−{formatMoney(voucherDiscount)}</span></div> : null}
              {stampDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Stamp card", "Kartu stempel")}</span><span>−{formatMoney(stampDiscount)}</span></div> : null}
              {pointsDiscount > 0 ? <div className="flex justify-between text-success"><span>{pointsUsedLabel}</span><span>−{formatMoney(pointsDiscount)}</span></div> : null}
              {tax > 0 ? <div className="flex justify-between"><span>{t("Tax", "Pajak")}</span><span>{formatMoney(tax)}</span></div> : null}
              {rounding !== 0 ? <div className="flex justify-between"><span>{t("Rounding", "Pembulatan")}</span><span>{rounding > 0 ? "" : "−"}{formatMoney(Math.abs(rounding))}</span></div> : null}
              {deliveryFee > 0 ? <div className="flex justify-between"><span>{t("Delivery", "Ongkir")}</span><span>{formatMoney(deliveryFee)}</span></div> : null}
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
          {returns.length > 0 ? (
            <div className="mt-5 border-t border-ink/10 pt-4 text-sm">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{t("Returns", "Retur")}</p>
              {returns.map((row) => (
                <div className="mt-2" key={row.id}>
                  <div className="flex justify-between gap-3">
                    <span><span className="font-semibold">{row.number}</span> <span className="text-muted">· {formatDate(row.createdAt)}</span></span>
                    <span className={row.refund > 0 ? "text-brand-strong" : "text-muted"}>{row.refund > 0 ? `−${formatMoney(row.refund)}` : t("No refund", "Tanpa pengembalian dana")}</span>
                  </div>
                  <p className="text-muted">{returnedItems(row)} · {row.restock ? t("back in stock", "kembali ke stok") : t("written off (damaged)", "dihapus (rusak)")}{row.refund > 0 ? ` · ${paymentLabel(row.refundMethod)}` : ""}{row.reason ? ` · ${row.reason}` : ""}</p>
                  {row.pointsBack > 0 ? <p className="text-xs text-muted">{t(`${row.pointsBack} ${row.pointsBack === 1 ? "point" : "points"} taken back`, `${row.pointsBack} poin ditarik kembali`)}</p> : null}
                </div>
              ))}
              {returns.length > 1 ? <div className="mt-2 flex justify-between border-t border-ink/10 pt-2 font-semibold"><span>{t("Given back in all", "Total dikembalikan")}</span><span>{formatMoney(refundedTotal)}</span></div> : null}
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

        {canReturn || returning ? (
          <div className="no-print mt-4 surface p-4">
            {returning ? (
              <form className="space-y-4" onSubmit={(event) => void handleReturn(event)}>
                <div>
                  <h2 className="text-sm font-semibold">{t("Take items back", "Retur barang")}</h2>
                  <p className="mt-1 text-xs text-muted">{t("Enter how many of each item the customer brings back.", "Isi berapa banyak tiap barang yang dikembalikan pelanggan.")}</p>
                </div>
                <div className="inset-panel overflow-hidden text-sm">
                  {returnRows.map((row) => (
                    <div className="flex items-center justify-between gap-3 border-b border-ink/10 px-3 py-2.5 last:border-0" key={row.productId}>
                      <div className="min-w-0">
                        <p className="font-semibold">{row.productName}</p>
                        <p className="text-xs text-muted">{t(`Sold ${row.sold}`, `Terjual ${row.sold}`)}{row.returned > 0 ? t(` · ${row.returned} returned already`, ` · ${row.returned} sudah diretur`) : ""} · {formatMoney(row.unitPrice)}</p>
                      </div>
                      <input aria-label={t(`How many ${row.productName} come back`, `Jumlah ${row.productName} yang diretur`)} className="field w-20 px-2 py-1.5 text-right text-sm outline-none" disabled={row.left === 0} inputMode="numeric" max={row.left} min="0" placeholder="0" step="1" type="number" value={returning.quantities[row.productId] ?? ""} onChange={(event) => updateReturning({ quantities: { ...returning.quantities, [row.productId]: event.target.value } })} />
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="text-xs font-semibold">{t("Money given back", "Dana dikembalikan")} ({currency})<input className="field mt-1 block w-40 px-2 py-1.5 text-sm outline-none" min="0" step="any" type="number" value={returning.refund} onChange={(event) => updateReturning({ refund: event.target.value, refundTouched: true })} /></label>
                  <label className="text-xs font-semibold">{t("Paid back by", "Dikembalikan lewat")}<select className="field mt-1 block px-2 py-1.5 text-sm outline-none" value={returning.method} onChange={(event) => updateReturning({ method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
                  {returning.refundTouched && Math.abs(refundTyped - suggested) > 0.5 ? <button className="secondary-btn px-3 py-1.5 text-xs" onClick={() => updateReturning({ refundTouched: false })} type="button">{t(`Use ${formatMoney(suggested)}`, `Pakai ${formatMoney(suggested)}`)}</button> : null}
                </div>
                <p className="text-xs leading-5 text-muted">
                  {t(`Suggested: what the customer paid for these items, with tax and after any discount. Up to ${formatMoney(leftToRefund)} can still be given back.`, `Saran: yang dibayar pelanggan untuk barang ini, termasuk pajak dan setelah diskon. Maksimal ${formatMoney(leftToRefund)} masih bisa dikembalikan.`)}
                  {returning.method === "cash" && refundTyped > 0 ? ` ${t("Cash comes out of the till, so the open shift expects that much less.", "Tunai diambil dari laci, jadi shift yang buka mengharapkan uang lebih sedikit.")}` : ""}
                </p>
                <label className="flex items-start gap-2 text-sm">
                  <input checked={returning.restock} className="mt-1" type="checkbox" onChange={(event) => updateReturning({ restock: event.target.checked })} />
                  <span>{t("Put the items back in stock", "Kembalikan barang ke stok")}<span className="block text-xs text-muted">{t("Untick for damaged items: they are written off and their cost stays in cost of goods sold.", "Hapus centang untuk barang rusak: barang dihapus dan biayanya tetap di HPP.")}</span></span>
                </label>
                <label className="block text-xs font-semibold">{t("Reason (optional)", "Alasan (opsional)")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" maxLength={200} placeholder={t("e.g. wrong scent", "mis. salah aroma")} value={returning.reason} onChange={(event) => updateReturning({ reason: event.target.value })} /></label>
                {sale.pointsEarned && sale.customerName ? <p className="text-xs text-muted">{t(`${sale.customerName} loses the points this sale earned on the returned items.`, `Poin ${sale.customerName} dari barang yang diretur ditarik kembali.`)}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button className="primary-btn px-3 py-2 text-xs" disabled={savingReturn} type="submit">{savingReturn ? t("Saving...", "Menyimpan...") : t("Save return", "Simpan retur")}</button>
                  <button className="secondary-btn px-3 py-2 text-xs" onClick={() => { setReturning(null); setReturnStatus(null); }} type="button">{t("Cancel", "Batal")}</button>
                </div>
              </form>
            ) : <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => { setReturnStatus(null); setReturning({ quantities: {}, refund: "0", refundTouched: false, method: sale.paymentMethod, restock: true, reason: "" }); }} type="button">{t("Return items", "Retur barang")}</button>}
            {returnStatus ? <p aria-live="polite" className="mt-2 text-xs text-muted">{tx(returnStatus)}</p> : null}
          </div>
        ) : returnStatus ? <p aria-live="polite" className="no-print mt-4 text-xs text-muted">{tx(returnStatus)}</p> : null}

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
