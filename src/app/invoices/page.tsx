"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { documentTotals, getInvoices, isExpiredQuote, isOverdue, paymentState, type DocumentKind, type InvoiceView } from "@/lib/invoices/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { getStoreSettings } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

import { badgeClass, documentBadge } from "./document-badge";

type Filter = "all" | DocumentKind;

export default function InvoicesPage() {
  const { formatMoney, formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [documents, setDocuments] = useState<InvoiceView[]>([]);
  const [taxPct, setTaxPct] = useState(0);
  const [today, setToday] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Text>(text("Loading invoices...", "Memuat invoice..."));

  const load = useCallback(async () => {
    try {
      const [currentRole, rows, settings] = await Promise.all([getCurrentUserRole(), getInvoices(), getStoreSettings()]);
      setRole(currentRole);
      setDocuments(rows);
      setTaxPct(settings.taxPct);
      setToday(localDateKey(new Date()));
      setStatus(text(`${rows.length} documents`, `${rows.length} dokumen`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load invoices.", "Gagal memuat invoice."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const totalOf = useCallback((document: InvoiceView) => documentTotals(document, taxPct).total, [taxPct]);

  const summary = useMemo(() => {
    let toCollect = 0;
    let unpaidCount = 0;
    let overdue = 0;
    let overdueCount = 0;
    let quoted = 0;
    let quoteCount = 0;
    for (const document of documents) {
      const state = paymentState(document);
      if (state === "unpaid" || state === "partly_paid") {
        const owed = totalOf(document) - document.paidAmount;
        toCollect += owed;
        unpaidCount += 1;
        if (today && isOverdue(document, today)) {
          overdue += owed;
          overdueCount += 1;
        }
      }
      if (document.kind === "quote" && (document.status === "draft" || document.status === "sent") && !(today && isExpiredQuote(document, today))) {
        quoted += totalOf(document);
        quoteCount += 1;
      }
    }
    return { toCollect, unpaidCount, overdue, overdueCount, quoted, quoteCount };
  }, [documents, today, totalOf]);

  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return documents.filter((document) => (filter === "all" || document.kind === filter) && (!query || document.number.toLowerCase().includes(query) || document.customerName.toLowerCase().includes(query)));
  }, [documents, filter, search]);

  const canEdit = role === "owner" || role === "manager";
  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Invoices", "Invoice")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Invoices and quotes are for managers and owners.", "Invoice dan penawaran hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const dateText = (key: string | null) => (key ? formatDate(`${key}T00:00:00`, { dateStyle: "medium" }) : "—");
  // "1 invoice", "2 invoices". Indonesian nouns do not change.
  const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav
        title={t("Invoices", "Invoice")}
        subtitle={t("Invoices and quotes for customers", "Invoice dan penawaran harga untuk pelanggan")}
        right={<>
          <Link className="secondary-btn px-4 py-2 text-sm" href="/invoices/new?kind=quote">{t("New quote", "Penawaran baru")}</Link>
          <Link className="primary-btn px-4 py-2 text-sm" href="/invoices/new">{t("New invoice", "Invoice baru")}</Link>
        </>}
      />

      <div className="mx-auto max-w-7xl p-6 sm:p-10">
        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="surface p-5"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Still to collect", "Belum ditagih lunas")}</p><p className="mt-1 text-2xl font-semibold">{formatMoney(summary.toCollect)}</p><p className="text-xs text-muted">{t(`${count(summary.unpaidCount, "invoice", "invoices")} not fully paid`, `${summary.unpaidCount} invoice belum lunas`)}</p></div>
          <div className="surface p-5"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Overdue", "Lewat jatuh tempo")}</p><p className={`mt-1 text-2xl font-semibold ${summary.overdue > 0 ? "text-brand-strong" : ""}`}>{formatMoney(summary.overdue)}</p><p className="text-xs text-muted">{t(`${count(summary.overdueCount, "invoice", "invoices")} past the due date`, `${summary.overdueCount} invoice lewat jatuh tempo`)}</p></div>
          <div className="surface p-5"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Open quotes", "Penawaran berjalan")}</p><p className="mt-1 text-2xl font-semibold">{formatMoney(summary.quoted)}</p><p className="text-xs text-muted">{t(`${count(summary.quoteCount, "quote", "quotes")} waiting for an answer`, `${summary.quoteCount} penawaran menunggu jawaban`)}</p></div>
        </div>

        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div aria-label={t("Show", "Tampilkan")} className="segmented flex text-sm" role="group">
              <button aria-pressed={filter === "all"} className="px-4 py-2" onClick={() => setFilter("all")} type="button">{t("All", "Semua")}</button>
              <button aria-pressed={filter === "invoice"} className="px-4 py-2" onClick={() => setFilter("invoice")} type="button">{t("Invoices", "Invoice")}</button>
              <button aria-pressed={filter === "quote"} className="px-4 py-2" onClick={() => setFilter("quote")} type="button">{t("Quotes", "Penawaran")}</button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="sr-only" htmlFor="invoice-search">{t("Search by number or customer", "Cari nomor atau pelanggan")}</label>
              <input className="field w-56 px-3 py-2 text-sm outline-none" id="invoice-search" placeholder={t("Search number or customer", "Cari nomor atau pelanggan")} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[680px]">
              <div className="grid grid-cols-[minmax(180px,1.4fr)_110px_110px_130px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Number and customer", "Nomor dan pelanggan")}</span>
                <span>{t("Date", "Tanggal")}</span>
                <span>{t("Due / valid until", "Jatuh tempo / berlaku")}</span>
                <span className="text-right">Total</span>
                <span className="text-right">Status</span>
              </div>
              {shown.length === 0 ? (
                <p className="p-8 text-sm text-muted">{documents.length === 0 ? t("No invoices or quotes yet. Write a quote for a reseller, or an invoice for an order that will be paid later.", "Belum ada invoice atau penawaran. Buat penawaran untuk reseller, atau invoice untuk pesanan yang dibayar belakangan.") : t("Nothing matches this search.", "Tidak ada yang cocok.")}</p>
              ) : shown.map((document) => {
                const badge = documentBadge(document, today);
                const total = totalOf(document);
                const owed = paymentState(document) && paymentState(document) !== "paid" ? total - document.paidAmount : 0;
                return (
                  <Link className="grid grid-cols-[minmax(180px,1.4fr)_110px_110px_130px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 transition last:border-0 hover:bg-white/60" href={`/invoices/${document.id}`} key={document.id}>
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-semibold text-ink">{document.number}</p>
                      <p className="mt-0.5 truncate text-xs text-muted">{document.customerName} · {t(count(document.items.length, "item", "items"), `${document.items.length} barang`)}</p>
                    </div>
                    <span className="text-sm text-muted">{dateText(document.issuedOn)}</span>
                    <span className={`text-sm ${today && isOverdue(document, today) ? "font-semibold text-brand-strong" : "text-muted"}`}>{dateText(document.dueOn)}</span>
                    <span className="text-right">
                      <span className="block text-sm font-semibold">{formatMoney(total)}</span>
                      {owed > 0 && document.paidAmount > 0 ? <span className="block text-xs text-muted">{t(`${formatMoney(owed)} left`, `sisa ${formatMoney(owed)}`)}</span> : null}
                    </span>
                    <span className="text-right"><span className={`pill text-xs ${badgeClass[badge.tone]}`}>{tx(badge.label)}</span></span>
                  </Link>
                );
              })}
            </div>
          </div>
          <p className="mt-4 text-xs leading-5 text-muted">{t("Issuing an invoice records it as a sale paid later: stock goes down and the customer owes the total on the Debts page. Quotes never change stock.", "Menerbitkan invoice mencatatnya sebagai penjualan bayar nanti: stok berkurang dan pelanggan tercatat berutang di halaman Utang piutang. Penawaran tidak mengubah stok.")}</p>
        </section>
      </div>
    </main>
  );
}
