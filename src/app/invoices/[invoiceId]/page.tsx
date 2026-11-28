"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, use, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { getCustomers } from "@/lib/customers/repository";
import { getSalePayments, recordSalePayment } from "@/lib/debts/repository";
import { getDeviceLocationId } from "@/lib/locations/repository";
import { canEditDocument, deleteInvoice, documentTotals, getInvoice, invoiceFromQuote, issueInvoice, saveInvoice, setQuoteStatus, type InvoiceView, type QuoteStatus } from "@/lib/invoices/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import type { SalePayment } from "@/lib/shifts/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { whatsappLink, whatsappNumber } from "@/lib/whatsapp";

import { badgeClass, documentBadge, kindLabel } from "../document-badge";

export default function InvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = use(params);
  const router = useRouter();
  const { currency, formatMoney, formatDate, parseInput, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [doc, setDoc] = useState<InvoiceView | null>(null);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [phone, setPhone] = useState("");
  const [payments, setPayments] = useState<SalePayment[]>([]);
  const [today, setToday] = useState("");
  const [status, setStatus] = useState<Text>(text("Loading...", "Memuat..."));
  const [notice, setNotice] = useState<Text | null>(null);
  const [confirming, setConfirming] = useState<"issue" | "delete" | null>(null);
  const [paying, setPaying] = useState<{ amount: string; method: PaymentMethod } | null>(null);
  const [isWorking, setIsWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      const [currentRole, row, storeSettings, customers] = await Promise.all([getCurrentUserRole(), getInvoice(invoiceId), getStoreSettings(), getCustomers()]);
      setRole(currentRole);
      setDoc(row);
      setSettings(storeSettings);
      setToday(localDateKey(new Date()));
      setPhone((row?.customerId ? customers.find((customer) => customer.id === row.customerId)?.phone : "") ?? "");
      setPayments(row?.saleId ? await getSalePayments(row.saleId) : []);
      setStatus(row ? text("") : text("This document was not found.", "Dokumen tidak ditemukan."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the document.", "Gagal memuat dokumen."));
    }
  }, [invoiceId]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const nav = (title: string) => <AppNav right={<Link className="nav-link" href="/invoices">← {t("All invoices", "Semua invoice")}</Link>} title={title} />;
  const canManage = role === "owner" || role === "manager";

  if (!doc || !canManage) {
    const message = role !== null && !canManage ? t("Invoices and quotes are for managers and owners.", "Invoice dan penawaran hanya untuk manajer dan pemilik.") : tx(status);
    return <main className="min-h-full min-w-0 flex-1 text-ink">{nav(t("Invoice", "Invoice"))}<div className="mx-auto max-w-2xl p-6 sm:p-10"><p className="text-sm text-muted">{message}</p></div></main>;
  }

  /** Runs an action, shows how it went, and reloads the document. */
  async function act(working: Text, done: Text, action: () => Promise<unknown>) {
    setIsWorking(true);
    setNotice(working);
    try {
      await action();
      setConfirming(null);
      setPaying(null);
      await load();
      setNotice(done);
    } catch (error) {
      setNotice(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
    } finally {
      setIsWorking(false);
    }
  }

  const current = doc;
  const isQuote = current.kind === "quote";
  const totals = documentTotals(current, settings.taxPct);
  const owed = current.status === "issued" ? Math.max(0, totals.total - current.paidAmount) : 0;
  const badge = documentBadge(current, today);
  const itemCount = current.items.reduce((sum, line) => sum + line.quantity, 0);
  const dateText = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "long" });
  const discountLabel = current.discountKind === "percent" ? t(`Discount (${current.discountValue}%)`, `Diskon (${current.discountValue}%)`) : t("Discount", "Diskon");
  // An issued invoice keeps its tax amount; the rate shown is the store's now, so only show it before issuing.
  const taxLabel = current.status !== "issued" && settings.taxPct > 0 ? t(`Tax (PPN ${settings.taxPct}%)`, `Pajak (PPN ${settings.taxPct}%)`) : t("Tax", "Pajak");
  const [businessName, ...businessLines] = settings.invoiceHeader.split("\n");
  const dueLabel = isQuote ? t("Valid until", "Berlaku sampai") : t("Due date", "Jatuh tempo");
  const heading = `${tx(kindLabel(current.kind))} ${current.number}`;

  // The document as plain text, in the current language and currency, for a WhatsApp message.
  const message = [
    businessName?.trim() ? `${heading} · ${businessName.trim()}` : heading,
    `${isQuote ? t("For", "Untuk") : t("Bill to", "Ditagihkan ke")}: ${current.customerName}`,
    `${t("Date", "Tanggal")}: ${dateText(current.issuedOn)}`,
    current.dueOn ? `${dueLabel}: ${dateText(current.dueOn)}` : null,
    "",
    ...current.items.map((line) => `${line.quantity}x ${line.description} @ ${formatMoney(line.unitPrice)} = ${formatMoney(line.quantity * line.unitPrice)}`),
    "",
    totals.discount > 0 || totals.tax > 0 ? `${t("Items", "Barang")}: ${formatMoney(totals.subtotal)}` : null,
    totals.discount > 0 ? `${discountLabel}: -${formatMoney(totals.discount)}` : null,
    totals.tax > 0 ? `${taxLabel}: ${formatMoney(totals.tax)}` : null,
    `Total: ${formatMoney(totals.total)}`,
    owed > 0 && current.paidAmount > 0 ? `${t("Still to pay", "Sisa tagihan")}: ${formatMoney(owed)}` : null,
    current.notes ? `\n${current.notes}` : null,
  ].filter((line) => line !== null).join("\n");

  const quoteStatus = (next: QuoteStatus, done: Text) => void act(text("Saving...", "Menyimpan..."), done, () => setQuoteStatus(current.id, next));

  async function turnIntoInvoice() {
    setIsWorking(true);
    setNotice(text("Making the invoice...", "Membuat invoice..."));
    try {
      const id = await saveInvoice(null, invoiceFromQuote(current, settings.invoiceDueDays));
      router.push(`/invoices/${id}`);
    } catch (error) {
      setNotice(error instanceof Error ? text(error.message) : text("Could not make the invoice.", "Gagal membuat invoice."));
      setIsWorking(false);
    }
  }

  async function handleDelete() {
    setIsWorking(true);
    try {
      await deleteInvoice(current.id);
      router.push("/invoices");
    } catch (error) {
      setNotice(error instanceof Error ? text(error.message) : text("Could not delete.", "Gagal menghapus."));
      setIsWorking(false);
    }
  }

  function handlePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paying || !current.saleId) return;
    const saleId = current.saleId;
    void act(text("Saving payment...", "Menyimpan pembayaran..."), text("Payment recorded", "Pembayaran tercatat"), () => recordSalePayment(saleId, parseInput(paying.amount), paying.method, getDeviceLocationId()));
  }

  const hasPhone = Boolean(whatsappNumber(phone));
  const smallButton = "secondary-btn px-4 py-2.5 text-sm";

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      {nav(heading)}
      <div className="mx-auto max-w-3xl p-6 sm:p-10">
        <article className="surface p-6 sm:p-10">
          <header className="flex flex-wrap items-start justify-between gap-6 border-b border-ink/10 pb-6">
            <div className="min-w-0 text-sm text-muted">
              {businessName?.trim() ? <p className="text-lg font-semibold text-ink">{businessName.trim()}</p> : <p className="no-print text-xs">{t("Add your business name and address in Settings.", "Tambahkan nama dan alamat usaha di Pengaturan.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/settings">{t("Settings", "Pengaturan")}</Link></p>}
              {businessLines.length > 0 ? <p className="mt-1 whitespace-pre-line">{businessLines.join("\n")}</p> : null}
            </div>
            <div className="text-right">
              <p className="text-3xl font-semibold tracking-tight">{isQuote ? t("Quotation", "Penawaran Harga") : "Invoice"}</p>
              <p className="mt-1 font-mono text-sm text-muted">{current.number}</p>
              <p className="mt-2"><span className={`pill text-xs ${badgeClass[badge.tone]}`}>{tx(badge.label)}</span></p>
            </div>
          </header>

          <div className="grid grid-cols-1 gap-6 py-6 text-sm sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{isQuote ? t("For", "Untuk") : t("Bill to", "Ditagihkan ke")}</p>
              <p className="mt-1 text-base font-semibold">{current.customerName}</p>
              {phone ? <p className="text-muted">{phone}</p> : null}
            </div>
            <dl className="space-y-1 sm:text-right">
              <div><dt className="inline text-muted">{t("Date", "Tanggal")}: </dt><dd className="inline font-semibold">{dateText(current.issuedOn)}</dd></div>
              {current.dueOn ? <div><dt className="inline text-muted">{dueLabel}: </dt><dd className="inline font-semibold">{dateText(current.dueOn)}</dd></div> : null}
            </dl>
          </div>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-ink/15 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">
                <th className="py-2 pr-3" scope="col">{t("Item", "Barang")}</th>
                <th className="py-2 pr-3 text-right" scope="col">{t("Qty", "Jml")}</th>
                <th className="py-2 pr-3 text-right" scope="col">{t("Price each", "Harga satuan")}</th>
                <th className="py-2 text-right" scope="col">{t("Amount", "Jumlah")}</th>
              </tr>
            </thead>
            <tbody>
              {current.items.map((line, index) => (
                <tr className="border-b border-ink/10" key={`${line.productId}-${index}`}>
                  <td className="py-3 pr-3 font-semibold">{line.description}</td>
                  <td className="py-3 pr-3 text-right">{line.quantity}</td>
                  <td className="py-3 pr-3 text-right text-muted">{formatMoney(line.unitPrice)}</td>
                  <td className="py-3 text-right">{formatMoney(line.quantity * line.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="ml-auto mt-4 max-w-xs space-y-1.5 text-sm">
            {totals.discount > 0 || totals.tax > 0 ? <div className="flex justify-between text-muted"><dt>{t("Items", "Barang")}</dt><dd>{formatMoney(totals.subtotal)}</dd></div> : null}
            {totals.discount > 0 ? <div className="flex justify-between text-success"><dt>{discountLabel}</dt><dd>−{formatMoney(totals.discount)}</dd></div> : null}
            {totals.tax > 0 ? <div className="flex justify-between text-muted"><dt>{taxLabel}</dt><dd>{formatMoney(totals.tax)}</dd></div> : null}
            <div className="flex justify-between border-t border-ink/15 pt-2 text-lg font-semibold"><dt>Total</dt><dd>{formatMoney(totals.total)}</dd></div>
            {current.status === "issued" && current.paidAmount > 0 ? <div className="flex justify-between text-muted"><dt>{t("Paid", "Dibayar")}</dt><dd>{formatMoney(current.paidAmount)}</dd></div> : null}
            {owed > 0 ? <div className="flex justify-between font-semibold text-brand-strong"><dt>{t("Still to pay", "Sisa tagihan")}</dt><dd>{formatMoney(owed)}</dd></div> : null}
          </dl>

          {current.notes ? <div className="mt-8 border-t border-ink/10 pt-4 text-sm"><p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{t("Notes", "Catatan")}</p><p className="mt-1 whitespace-pre-line text-muted">{current.notes}</p></div> : null}

          {payments.length > 0 ? (
            <div className="mt-6 border-t border-ink/10 pt-4 text-sm">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{t("Payments", "Pembayaran")}</p>
              {payments.map((payment) => <div className="mt-2 flex justify-between" key={payment.id}><span className="text-muted">{formatDate(payment.paidAt)} · {paymentLabel(payment.method)}</span><span>{formatMoney(payment.amount)}</span></div>)}
            </div>
          ) : null}
        </article>

        <div className="no-print mt-4 surface space-y-3 p-4">
          {current.madeInvoice ? <p className="text-sm text-muted">{t("Turned into invoice", "Sudah dijadikan invoice")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href={`/invoices/${current.madeInvoice.id}`}>{current.madeInvoice.number}</Link>.</p> : null}
          {current.sourceQuoteId ? <p className="text-sm text-muted">{t("Made from a quote.", "Dibuat dari penawaran.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href={`/invoices/${current.sourceQuoteId}`}>{t("Open the quote", "Buka penawaran")}</Link></p> : null}
          {current.saleId ? <p className="text-sm text-muted">{t("Issued: recorded as a sale paid later.", "Sudah terbit: tercatat sebagai penjualan bayar nanti.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href={`/sales/${current.saleId}`}>{t("Open the sale", "Buka penjualan")}</Link></p> : null}

          <div className="flex flex-wrap gap-2">
            {!isQuote && current.status === "draft" ? <button className="primary-btn px-4 py-2.5 text-sm" disabled={isWorking} onClick={() => setConfirming("issue")} type="button">{t("Issue invoice", "Terbitkan invoice")}</button> : null}
            {owed > 0 && !paying ? <button className="primary-btn px-4 py-2.5 text-sm" disabled={isWorking} onClick={() => setPaying({ amount: String(Math.round(owed)), method: "transfer" })} type="button">{t("Record a payment", "Catat pembayaran")}</button> : null}
            {isQuote && current.status !== "declined" && !current.madeInvoice ? <button className="primary-btn px-4 py-2.5 text-sm" disabled={isWorking} onClick={() => void turnIntoInvoice()} type="button">{t("Turn into invoice", "Jadikan invoice")}</button> : null}
            {canEditDocument(current) ? <Link className={smallButton} href={`/invoices/${current.id}/edit`}>{t("Edit", "Ubah")}</Link> : null}
            {isQuote && current.status === "draft" ? <button className={smallButton} disabled={isWorking} onClick={() => quoteStatus("sent", text("Marked as sent", "Ditandai terkirim"))} type="button">{t("Mark as sent", "Tandai terkirim")}</button> : null}
            {isQuote && (current.status === "draft" || current.status === "sent") ? <button className={smallButton} disabled={isWorking} onClick={() => quoteStatus("accepted", text("Marked as accepted", "Ditandai diterima"))} type="button">{t("Customer accepted", "Pelanggan setuju")}</button> : null}
            {isQuote && (current.status === "draft" || current.status === "sent") ? <button className={smallButton} disabled={isWorking} onClick={() => quoteStatus("declined", text("Marked as declined", "Ditandai ditolak"))} type="button">{t("Customer declined", "Pelanggan menolak")}</button> : null}
            {isQuote && current.status === "declined" ? <button className={smallButton} disabled={isWorking} onClick={() => quoteStatus("sent", text("Quote reopened", "Penawaran dibuka lagi"))} type="button">{t("Reopen", "Buka lagi")}</button> : null}
            <button className={smallButton} onClick={() => window.print()} type="button">{t("Print or save as PDF", "Cetak atau simpan PDF")}</button>
            <a className={`${smallButton} inline-flex items-center`} href={whatsappLink(phone, message)} rel="noopener noreferrer" target="_blank">{hasPhone ? t(`Send to ${current.customerName} on WhatsApp`, `Kirim ke ${current.customerName} lewat WhatsApp`) : t("Share on WhatsApp", "Bagikan lewat WhatsApp")}</a>
            {!current.saleId && !current.madeInvoice ? <button className="rounded-xl px-4 py-2.5 text-sm font-semibold text-brand-strong transition hover:bg-danger-soft" disabled={isWorking} onClick={() => setConfirming("delete")} type="button">{t("Delete", "Hapus")}</button> : null}
          </div>

          {confirming === "issue" ? (
            <div className="rounded-2xl border border-danger-line bg-danger-soft p-4 text-sm">
              <p className="text-ink">{t(
                `Issue ${current.number}? ${itemCount} items leave stock now, and ${current.customerName} will owe ${formatMoney(totals.total)}${current.dueOn ? `, due ${dateText(current.dueOn)}` : ""}. An issued invoice cannot be changed or deleted.`,
                `Terbitkan ${current.number}? ${itemCount} barang keluar dari stok sekarang, dan ${current.customerName} tercatat berutang ${formatMoney(totals.total)}${current.dueOn ? `, jatuh tempo ${dateText(current.dueOn)}` : ""}. Invoice yang sudah terbit tidak bisa diubah atau dihapus.`,
              )}</p>
              <div className="mt-3 flex gap-2">
                <button className="primary-btn px-4 py-2 text-sm" disabled={isWorking} onClick={() => void act(text("Issuing...", "Menerbitkan..."), text("Issued. The customer now owes it on the Debts page.", "Terbit. Tagihan pelanggan tercatat di halaman Utang piutang."), () => issueInvoice(current.id))} type="button">{t("Issue invoice", "Terbitkan invoice")}</button>
                <button className="secondary-btn px-4 py-2 text-sm" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button>
              </div>
            </div>
          ) : null}

          {confirming === "delete" ? (
            <div className="rounded-2xl border border-danger-line bg-danger-soft p-4 text-sm">
              <p className="text-ink">{t(`Delete ${current.number}? This cannot be undone. Stock is not affected.`, `Hapus ${current.number}? Tidak bisa dibatalkan. Stok tidak terpengaruh.`)}</p>
              <div className="mt-3 flex gap-2">
                <button className="rounded-xl bg-brand-strong px-4 py-2 text-sm font-semibold text-white transition hover:bg-ink" disabled={isWorking} onClick={() => void handleDelete()} type="button">{t("Delete", "Hapus")}</button>
                <button className="secondary-btn px-4 py-2 text-sm" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button>
              </div>
            </div>
          ) : null}

          {paying ? (
            <form className="flex flex-wrap items-end gap-2" onSubmit={handlePayment}>
              <label className="text-xs font-semibold">{t("Amount", "Jumlah")} ({currency})<input autoFocus required className="field mt-1 block w-36 px-2 py-1.5 text-sm outline-none" min="0" step="any" type="number" value={paying.amount} onChange={(event) => setPaying({ ...paying, amount: event.target.value })} /></label>
              <label className="text-xs font-semibold">{t("Method", "Metode")}<select className="field mt-1 block px-2 py-1.5 text-sm outline-none" value={paying.method} onChange={(event) => setPaying({ ...paying, method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
              <button className="primary-btn px-3 py-2 text-xs" disabled={isWorking} type="submit">{t("Save payment", "Simpan pembayaran")}</button>
              <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setPaying(null)} type="button">{t("Cancel", "Batal")}</button>
              <span className="w-full text-xs text-muted">{t(`Still owed ${formatMoney(owed)}`, `Sisa ${formatMoney(owed)}`)}</span>
            </form>
          ) : null}

          {notice ? <p aria-live="polite" className="text-sm text-muted">{tx(notice)}</p> : null}
        </div>
      </div>
    </main>
  );
}
