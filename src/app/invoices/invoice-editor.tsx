"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { getCustomers, type Customer } from "@/lib/customers/repository";
import { addDays, canEditDocument, documentTotals, getInvoice, saveInvoice, type DiscountKind, type DocumentKind } from "@/lib/invoices/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getPriceLevels, levelPrice, type PriceLevel } from "@/lib/price-lists/repository";
import { customerPriceLevelId, getTiers, memberDiscountPct, tierOf, type CustomerTier } from "@/lib/tiers/repository";
import { localDateKey } from "@/lib/reports/summary";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type LineForm = { key: string; productId: string; quantity: string; unitPrice: string };
// priceLevelId only helps fill in prices ("" for normal prices); it is not saved on the document.
type Form = { kind: DocumentKind; customerId: string; issuedOn: string; dueOn: string; discountKind: DiscountKind; discountValue: string; notes: string; priceLevelId: string; lines: LineForm[] };

const newLine = (): LineForm => ({ key: crypto.randomUUID(), productId: "", quantity: "1", unitPrice: "" });

/** The form for a new invoice or quote (invoiceId null), or for changing a draft. */
export function InvoiceEditor({ invoiceId }: { invoiceId: string | null }) {
  const router = useRouter();
  const { currency, convertInput, formatMoney, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [tiers, setTiers] = useState<CustomerTier[]>([]);
  const [priceLevels, setPriceLevels] = useState<PriceLevel[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [form, setForm] = useState<Form | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Text | null>(null);
  const [status, setStatus] = useState<Text | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // A stored amount (rupiah) as the text in a money box, in the chosen currency.
  const money = (value: number) => String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2)));
  // Loading fills the form once; it must not start again when the exchange rate arrives.
  const toInput = useRef(money);
  useEffect(() => {
    toInput.current = money;
  });

  useEffect(() => {
    const task = window.setTimeout(async () => {
      try {
        const [currentRole, catalog, customerRows, storeSettings, existing, tierRows, levelRows] = await Promise.all([getCurrentUserRole(), refreshCatalog(), getCustomers(), getStoreSettings(), invoiceId ? getInvoice(invoiceId) : Promise.resolve(null), getTiers(), getPriceLevels()]);
        setRole(currentRole);
        setProducts(catalog);
        setCustomers(customerRows);
        setTiers(tierRows);
        setPriceLevels(levelRows);
        setSettings(storeSettings);
        const toMoney = toInput.current;
        if (invoiceId) {
          if (!existing) {
            setBlocked(text("This document was not found.", "Dokumen tidak ditemukan."));
            return;
          }
          setNumber(existing.number);
          if (!canEditDocument(existing)) {
            setBlocked(text("This document can no longer be changed.", "Dokumen ini sudah tidak bisa diubah."));
            return;
          }
          setForm({
            kind: existing.kind,
            customerId: existing.customerId ?? "",
            issuedOn: existing.issuedOn,
            dueOn: existing.dueOn ?? "",
            discountKind: existing.discountKind,
            discountValue: existing.discountValue ? (existing.discountKind === "percent" ? String(existing.discountValue) : toMoney(existing.discountValue)) : "",
            notes: existing.notes,
            // New lines are priced at the customer's price list; the saved lines keep their prices.
            priceLevelId: customerPriceLevelId(customerRows.find((row) => row.id === existing.customerId), tierRows) ?? "",
            lines: existing.items.map((line) => ({ key: crypto.randomUUID(), productId: line.productId ?? "", quantity: String(line.quantity), unitPrice: toMoney(line.unitPrice) })),
          });
        } else {
          const kind: DocumentKind = new URLSearchParams(window.location.search).get("kind") === "quote" ? "quote" : "invoice";
          const today = localDateKey(new Date());
          setForm({ kind, customerId: "", issuedOn: today, dueOn: addDays(today, storeSettings.invoiceDueDays), discountKind: "percent", discountValue: "", notes: storeSettings.invoiceNotes, priceLevelId: "", lines: [newLine()] });
        }
      } catch (error) {
        setStatus(error instanceof Error ? text(error.message) : text("Could not load the form.", "Gagal memuat formulir."));
      } finally {
        setLoaded(true);
      }
    }, 0);
    return () => window.clearTimeout(task);
  }, [invoiceId]);

  const backHref = invoiceId ? `/invoices/${invoiceId}` : "/invoices";
  const back = <Link className="nav-link" href={backHref}>← {invoiceId ? t("Back to the document", "Kembali ke dokumen") : t("All invoices", "Semua invoice")}</Link>;
  const canEdit = role === "owner" || role === "manager";

  if (!loaded || !canEdit || blocked || !form) {
    const message = !loaded ? t("Loading...", "Memuat...") : !canEdit ? t("Invoices and quotes are for managers and owners.", "Invoice dan penawaran hanya untuk manajer dan pemilik.") : blocked ? tx(blocked) : status ? tx(status) : "";
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav right={back} title={number ?? t("Invoice", "Invoice")} /><div className="mx-auto max-w-2xl p-6 sm:p-10"><p className={loaded ? "rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong" : "text-sm text-muted"}>{message}</p></div></main>;
  }

  const update = (changes: Partial<Form>) => setForm((current) => (current ? { ...current, ...changes } : current));
  const updateLine = (key: string, changes: Partial<LineForm>) => setForm((current) => (current ? { ...current, lines: current.lines.map((line) => (line.key === key ? { ...line, ...changes } : line)) } : current));
  const removeLine = (key: string) => setForm((current) => (current ? { ...current, lines: current.lines.filter((line) => line.key !== key) } : current));
  const addLine = () => setForm((current) => (current ? { ...current, lines: [...current.lines, newLine()] } : current));

  const priceLevel = priceLevels.find((level) => level.id === form.priceLevelId) ?? null;

  function chooseProduct(key: string, productId: string) {
    const product = products.find((row) => row.id === productId);
    updateLine(key, { productId, unitPrice: product ? money(levelPrice(product, priceLevel)) : "" });
  }

  /** Fills every line in with its price on a price list ("" for normal prices). */
  function applyPriceLevel(levelId: string) {
    const level = priceLevels.find((row) => row.id === levelId) ?? null;
    setForm((current) => (current ? {
      ...current,
      priceLevelId: levelId,
      lines: current.lines.map((line) => {
        const product = products.find((row) => row.id === line.productId);
        return product ? { ...line, unitPrice: money(levelPrice(product, level)) } : line;
      }),
    } : current));
  }

  function chooseCustomer(customerId: string) {
    const customer = customers.find((row) => row.id === customerId);
    const pct = memberDiscountPct(customer, tiers);
    // A member's usual discount is filled in, unless a discount was already typed.
    if (customer && pct > 0 && form && !form.discountValue) update({ customerId, discountKind: "percent", discountValue: String(pct) });
    else update({ customerId });
    applyPriceLevel(customerPriceLevelId(customer, tiers) ?? "");
  }

  const toRupiah = (value: string) => (value === "" ? 0 : Math.round(parseInput(value)));
  const lines = form.lines.map((line) => ({ productId: line.productId, quantity: Number(line.quantity) || 0, unitPrice: toRupiah(line.unitPrice) }));
  const discountValue = form.discountKind === "percent" ? Number(form.discountValue) || 0 : toRupiah(form.discountValue);
  const totals = documentTotals({ items: lines.map((line) => ({ ...line, description: "" })), discountKind: form.discountKind, discountValue, tax: null, total: null }, settings.taxPct);
  const isQuote = form.kind === "quote";
  const customer = customers.find((row) => row.id === form.customerId);

  // How many of each product the document asks for, to warn before issuing runs out of stock.
  const wanted = new Map<string, number>();
  for (const line of lines) if (line.productId) wanted.set(line.productId, (wanted.get(line.productId) ?? 0) + line.quantity);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setIsSaving(true);
    setStatus(text("Saving...", "Menyimpan..."));
    try {
      const id = await saveInvoice(invoiceId, { kind: form.kind, customerId: form.customerId, issuedOn: form.issuedOn, dueOn: form.dueOn || null, discountKind: form.discountKind, discountValue, notes: form.notes, items: lines });
      router.push(`/invoices/${id}`);
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save.", "Gagal menyimpan."));
      setIsSaving(false);
    }
  }

  const title = invoiceId ? t(`Edit ${number}`, `Ubah ${number}`) : isQuote ? t("New quote", "Penawaran baru") : t("New invoice", "Invoice baru");
  const labelClass = "block text-sm font-semibold text-ink";

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={back} subtitle={isQuote ? t("Prices offered to a customer. Stock does not change.", "Harga yang ditawarkan ke pelanggan. Stok tidak berubah.") : t("Saved as a draft until you issue it.", "Tersimpan sebagai draf sampai diterbitkan.")} title={title} />

      <form className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]" onSubmit={(event) => void handleSubmit(event)}>
        <section className="surface min-w-0 space-y-6 p-5 sm:p-6">
          {invoiceId ? null : (
            <div aria-label={t("Document type", "Jenis dokumen")} className="segmented flex w-fit text-sm" role="group">
              <button aria-pressed={!isQuote} className="px-4 py-2" onClick={() => update({ kind: "invoice" })} type="button">Invoice</button>
              <button aria-pressed={isQuote} className="px-4 py-2" onClick={() => update({ kind: "quote" })} type="button">{t("Quote", "Penawaran")}</button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <label className={labelClass}>
              {isQuote ? t("For", "Untuk") : t("Bill to", "Ditagihkan ke")}
              <select className="input-field" required value={form.customerId} onChange={(event) => chooseCustomer(event.target.value)}>
                <option value="">{t("Choose a customer", "Pilih pelanggan")}</option>
                {customers.map((row) => {
                  const pct = memberDiscountPct(row, tiers);
                  const tier = tierOf(row, tiers);
                  return <option key={row.id} value={row.id}>{row.name}{tier || pct > 0 ? ` (${tier ? tier.name : t("member", "member")}${pct > 0 ? ` ${pct}%` : ""})` : ""}</option>;
                })}
              </select>
              {customers.length === 0 ? <span className="mt-1 block text-xs font-normal text-muted">{t("No customers yet.", "Belum ada pelanggan.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/customers">{t("Add one first", "Tambahkan dulu")}</Link></span> : customer?.phone ? <span className="mt-1 block text-xs font-normal text-muted">{customer.phone}</span> : null}
            </label>
            <label className={labelClass}>
              {t("Date", "Tanggal")}
              <input className="input-field" required type="date" value={form.issuedOn} onChange={(event) => update({ issuedOn: event.target.value })} />
            </label>
            <label className={labelClass}>
              {isQuote ? t("Valid until", "Berlaku sampai") : t("Due date", "Jatuh tempo")}
              <input className="input-field" min={form.issuedOn} type="date" value={form.dueOn} onChange={(event) => update({ dueOn: event.target.value })} />
            </label>
          </div>

          <fieldset>
            <legend className="text-sm font-semibold text-ink">{t("Items", "Barang")}</legend>
            {priceLevels.length > 0 ? (
              <label className="mt-2 flex w-fit items-center gap-2 text-xs font-semibold text-muted">
                {t("Prices", "Harga")}
                <select className="field px-2 py-1.5 text-sm font-normal text-ink outline-none" value={form.priceLevelId} onChange={(event) => applyPriceLevel(event.target.value)}>
                  <option value="">{t("Normal prices", "Harga normal")}</option>
                  {priceLevels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
                </select>
              </label>
            ) : null}
            <div className="mt-2 hidden grid-cols-[minmax(0,1fr)_80px_140px_120px_36px] gap-2 px-1 text-[11px] font-bold uppercase tracking-[0.14em] text-subtle sm:grid">
              <span>{t("Product", "Produk")}</span>
              <span>{t("Qty", "Jml")}</span>
              <span>{t("Price each", "Harga satuan")} ({currency})</span>
              <span className="text-right">{t("Amount", "Jumlah")}</span>
              <span />
            </div>
            <div className="mt-1 space-y-2">
              {form.lines.map((line, index) => {
                const product = products.find((row) => row.id === line.productId);
                const short = !isQuote && product && (wanted.get(product.id) ?? 0) > product.stock;
                const position = index + 1;
                return (
                  <div className="inset-panel p-2 sm:p-1.5" key={line.key}>
                    <div className="grid grid-cols-[minmax(0,1fr)_80px] gap-2 sm:grid-cols-[minmax(0,1fr)_80px_140px_120px_36px] sm:items-center">
                      <label className="col-span-2 sm:col-span-1">
                        <span className="sr-only">{t(`Product, line ${position}`, `Produk, baris ${position}`)}</span>
                        <select className="field w-full px-2 py-2 text-sm outline-none" required value={line.productId} onChange={(event) => chooseProduct(line.key, event.target.value)}>
                          <option value="">{t("Choose a product", "Pilih produk")}</option>
                          {products.map((row) => <option key={row.id} value={row.id}>{row.name} · {t("stock", "stok")} {row.stock}</option>)}
                        </select>
                      </label>
                      <label>
                        <span className="sr-only">{t(`Quantity, line ${position}`, `Jumlah, baris ${position}`)}</span>
                        <input className="field w-full px-2 py-2 text-sm outline-none" min="1" required step="1" type="number" value={line.quantity} onChange={(event) => updateLine(line.key, { quantity: event.target.value })} />
                      </label>
                      <label>
                        <span className="sr-only">{t(`Price each, line ${position}`, `Harga satuan, baris ${position}`)}</span>
                        <input className="field w-full px-2 py-2 text-sm outline-none" min="0" required step="any" type="number" value={line.unitPrice} onChange={(event) => updateLine(line.key, { unitPrice: event.target.value })} />
                      </label>
                      <span className="self-center text-right text-sm font-semibold">{formatMoney((Number(line.quantity) || 0) * toRupiah(line.unitPrice))}</span>
                      <button aria-label={t(`Remove line ${position}`, `Hapus baris ${position}`)} className="rounded-lg p-2 text-muted transition hover:bg-danger-soft hover:text-brand-strong disabled:opacity-40" disabled={form.lines.length === 1} onClick={() => removeLine(line.key)} type="button">
                        <svg aria-hidden="true" className="mx-auto h-4 w-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
                      </button>
                    </div>
                    {short && product ? <p className="px-1 pt-1 text-xs font-semibold text-brand-strong">{t(`Only ${product.stock} in stock. Issuing needs ${wanted.get(product.id)}.`, `Stok hanya ${product.stock}. Untuk diterbitkan perlu ${wanted.get(product.id)}.`)}</p> : null}
                  </div>
                );
              })}
            </div>
            <button className="secondary-btn mt-3 px-4 py-2 text-sm" onClick={addLine} type="button">+ {t("Add item", "Tambah barang")}</button>
          </fieldset>

          <label className={labelClass}>
            {t("Notes and payment details", "Catatan dan info pembayaran")}
            <textarea className="input-field min-h-28 resize-y" placeholder={t("e.g. Pay by transfer to BCA 123 456 7890", "mis. Transfer ke BCA 123 456 7890")} value={form.notes} onChange={(event) => update({ notes: event.target.value })} />
            <span className="mt-1 block text-xs font-normal text-muted">{t("The default text is set in Settings.", "Teks bawaan diatur di Pengaturan.")}</span>
          </label>
        </section>

        <aside className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24">
          <h2 className="text-xl font-semibold">{t("Summary", "Ringkasan")}</h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{t("Items", "Barang")}</dt><dd>{formatMoney(totals.subtotal)}</dd></div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">{t("Discount", "Diskon")}</dt>
                <dd className="text-success">{totals.discount > 0 ? `−${formatMoney(totals.discount)}` : formatMoney(0)}</dd>
              </div>
              <div className="mt-2 flex gap-2">
                <div aria-label={t("Discount type", "Jenis diskon")} className="segmented flex text-xs" role="group">
                  <button aria-pressed={form.discountKind === "percent"} className="px-3 py-1.5" onClick={() => update({ discountKind: "percent", discountValue: "" })} type="button">%</button>
                  <button aria-pressed={form.discountKind === "fixed"} className="px-3 py-1.5" onClick={() => update({ discountKind: "fixed", discountValue: "" })} type="button">{currency}</button>
                </div>
                <label className="flex-1">
                  <span className="sr-only">{form.discountKind === "percent" ? t("Discount in percent", "Diskon dalam persen") : t(`Discount in ${currency}`, `Diskon dalam ${currency}`)}</span>
                  <input className="field w-full px-2 py-1.5 text-sm outline-none" max={form.discountKind === "percent" ? "100" : undefined} min="0" placeholder="0" step="any" type="number" value={form.discountValue} onChange={(event) => update({ discountValue: event.target.value })} />
                </label>
              </div>
            </div>
            <div className="flex justify-between"><dt className="text-muted">{settings.taxPct > 0 ? t(`Tax (PPN ${settings.taxPct}%)`, `Pajak (PPN ${settings.taxPct}%)`) : t("Tax", "Pajak")}</dt><dd>{settings.taxPct > 0 ? formatMoney(totals.tax) : t("none", "tidak ada")}</dd></div>
            <div className="flex justify-between border-t border-ink/10 pt-3 text-lg font-semibold"><dt>Total</dt><dd>{formatMoney(totals.total)}</dd></div>
          </dl>
          <p className="mt-3 text-xs leading-5 text-muted">{t("Tax uses the rate in Settings. An issued invoice keeps the tax it was issued with.", "Pajak memakai tarif di Pengaturan. Invoice yang sudah terbit tetap memakai pajak saat diterbitkan.")}</p>

          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{isQuote ? t("Save quote", "Simpan penawaran") : t("Save draft", "Simpan draf")}</button>
          {status ? <p aria-live="polite" className="mt-3 text-sm text-brand-strong">{tx(status)}</p> : null}
          <p className="mt-4 text-xs leading-5 text-muted">{isQuote ? t("When the customer agrees, open the quote and turn it into an invoice.", "Jika pelanggan setuju, buka penawaran lalu jadikan invoice.") : t("Nothing changes in stock until you issue the invoice from its page.", "Stok tidak berubah sampai invoice diterbitkan dari halamannya.")}</p>
        </aside>
      </form>
    </main>
  );
}
