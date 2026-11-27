"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { consignmentSalePayload, consignmentTotals, createConsignment, deleteConsignment, getConsignments, lineLeft, lineQuantities, recordSupplierSold, returnConsignment, sellConsignment, type Consignment, type ConsignmentDirection } from "@/lib/consignment/repository";
import { getCustomers, type Customer } from "@/lib/customers/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getSuppliers, type Supplier } from "@/lib/materials/repository";
import { localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod, type SalePayload } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { whatsappLink } from "@/lib/whatsapp";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";

type FormLine = { key: string; productId: string; quantity: string; unitPrice: string };
type Action = { consignmentId: string; kind: "sold" | "returned"; quantities: Record<string, string>; method: PaymentMethod; payLater: boolean; dueOn: string };

const newLine = (): FormLine => ({ key: crypto.randomUUID(), productId: "", quantity: "1", unitPrice: "" });

export default function ConsignmentPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [consignments, setConsignments] = useState<Consignment[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [tab, setTab] = useState<ConsignmentDirection>("out");
  const [showSettled, setShowSettled] = useState(false);
  const [form, setForm] = useState({ partyId: "", startedOn: "", note: "", lines: [newLine()] });
  const [action, setAction] = useState<Action | null>(null);
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading consignment...", "Memuat konsinyasi..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, customerRows, supplierRows, catalog, storeSettings] = await Promise.all([getCurrentUserRole(), getConsignments(), getCustomers(), getSuppliers(), refreshCatalog(), getStoreSettings()]);
      setRole(currentRole);
      setConsignments(rows);
      setCustomers(customerRows);
      setSuppliers(supplierRows);
      setProducts(catalog);
      setSettings(storeSettings);
      const open = rows.filter((row) => !row.closedAt).length;
      setStatus(message ?? text(`${open} open · ${rows.length} in all`, `${open} berjalan · ${rows.length} total`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load consignment.", "Gagal memuat konsinyasi."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  /** A stored amount (rupiah) as the text in a money box, in the chosen currency. */
  const money = (value: number) => (value ? String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2))) : "");
  const productOf = (id: string) => products.find((product) => product.id === id);
  const shownDate = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });

  async function run(working: Text, done: Text, task: () => Promise<void>) {
    setIsSaving(true);
    setStatus(working);
    try {
      await task();
      await load(done);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  function switchTab(next: ConsignmentDirection) {
    setTab(next);
    setAction(null);
    setForm({ partyId: "", startedOn: "", note: "", lines: [newLine()] });
  }

  function setLine(key: string, changes: Partial<FormLine>) {
    setForm((current) => ({ ...current, lines: current.lines.map((line) => (line.key === key ? { ...line, ...changes } : line)) }));
  }

  /** Choosing a product fills in its price: what the partner pays (out) or what we pay the supplier (in). */
  function chooseProduct(key: string, productId: string) {
    const product = productOf(productId);
    setLine(key, { productId, unitPrice: product ? money(tab === "out" ? product.price : product.cost ?? 0) : "" });
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      direction: tab,
      partyId: form.partyId,
      startedOn: form.startedOn || localDateKey(new Date()),
      note: form.note,
      lines: form.lines.filter((line) => line.productId).map((line) => ({ productId: line.productId, quantity: Number(line.quantity), unitPrice: line.unitPrice ? parseInput(line.unitPrice) : 0 })),
    };
    let reference = "";
    const saved = await run(text("Recording consignment...", "Mencatat konsinyasi..."), text("Consignment recorded", "Konsinyasi dicatat"), async () => { reference = await createConsignment(input); });
    if (saved) {
      setStatus(tab === "out" ? text(`${reference} recorded: the goods are off the shelf and with the partner`, `${reference} dicatat: barang keluar dari stok dan ada di mitra`) : text(`${reference} recorded: the supplier's goods are on the shelf`, `${reference} dicatat: barang pemasok masuk stok`));
      setForm({ partyId: "", startedOn: "", note: "", lines: [newLine()] });
    }
  }

  function startAction(consignment: Consignment, kind: Action["kind"]) {
    setConfirmingDelete(null);
    setLastSaleId(null);
    // For a supplier's goods, what sold is what is no longer on the shelf.
    const suggest = (line: Consignment["lines"][number]) => {
      if (kind !== "sold" || consignment.direction !== "in") return "";
      const sold = Math.max(0, Math.min(lineLeft(line), lineLeft(line) - Math.max(0, productOf(line.productId)?.stock ?? 0)));
      return sold > 0 ? String(sold) : "";
    };
    setAction({ consignmentId: consignment.id, kind, quantities: Object.fromEntries(consignment.lines.filter((line) => lineLeft(line) > 0).map((line) => [line.id, suggest(line)])), method: "transfer", payLater: false, dueOn: "" });
  }

  const typedQuantities = (current: Action) => Object.fromEntries(Object.entries(current.quantities).map(([lineId, value]) => [lineId, value === "" ? 0 : Number(value)]));

  async function handleAction(event: FormEvent<HTMLFormElement>, consignment: Consignment) {
    event.preventDefault();
    if (!action) return;
    const current = action;
    let saleId = "";
    const done = current.kind === "returned"
      ? (consignment.direction === "out" ? text(`${consignment.reference}: goods back on the shelf`, `${consignment.reference}: barang kembali ke stok`) : text(`${consignment.reference}: goods given back to the supplier`, `${consignment.reference}: barang dikembalikan ke pemasok`))
      : (consignment.direction === "out" ? text(`${consignment.reference}: sale recorded`, `${consignment.reference}: penjualan dicatat`) : text(`${consignment.reference}: bill added to Debts`, `${consignment.reference}: tagihan masuk ke Utang piutang`));
    const saved = await run(text("Saving...", "Menyimpan..."), done, async () => {
      const rows = lineQuantities(consignment, typedQuantities(current));
      if (current.kind === "returned") await returnConsignment(consignment.id, rows);
      else if (consignment.direction === "in") await recordSupplierSold(consignment.id, rows, current.dueOn || null);
      else saleId = await sellConsignment(consignment, rows, current.method, { taxPct: settings.taxPct, roundingStep: settings.roundingStep, paid: !current.payLater, dueOn: current.payLater ? current.dueOn || null : null });
    });
    if (saved) {
      setAction(null);
      if (saleId) setLastSaleId(saleId);
    }
  }

  async function handleDelete(consignment: Consignment) {
    setConfirmingDelete(null);
    await run(text("Deleting...", "Menghapus..."), text(`${consignment.reference} deleted and stock put back`, `${consignment.reference} dihapus dan stok dikembalikan`), () => deleteConsignment(consignment.id));
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Consignment", "Konsinyasi")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Consignment is recorded by managers and owners.", "Konsinyasi dicatat oleh manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const open = (direction: ConsignmentDirection) => consignments.filter((row) => row.direction === direction && !row.closedAt);
  const summary = (direction: ConsignmentDirection) => open(direction).reduce((sum, row) => { const totals = consignmentTotals(row); return { units: sum.units + totals.left, value: sum.value + totals.leftValue }; }, { units: 0, value: 0 });
  const outSummary = summary("out");
  const inSummary = summary("in");
  const shown = consignments.filter((row) => row.direction === tab && (showSettled || !row.closedAt));
  const settledCount = consignments.filter((row) => row.direction === tab && row.closedAt).length;
  const parties = tab === "out" ? customers.map((row) => ({ id: row.id, name: row.name })) : suppliers.map((row) => ({ id: row.id, name: row.name }));
  const formTotal = form.lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (line.unitPrice ? parseInput(line.unitPrice) : 0), 0);

  const statement = (consignment: Consignment) => {
    const totals = consignmentTotals(consignment);
    const today = shownDate(localDateKey(new Date()));
    const lines = consignment.lines.map((line) => t(`- ${line.productName}: ${lineLeft(line)} of ${line.quantity} left, ${formatMoney(line.unitPrice)} each`, `- ${line.productName}: sisa ${lineLeft(line)} dari ${line.quantity}, ${formatMoney(line.unitPrice)}/pcs`)).join("\n");
    return consignment.direction === "out"
      ? t(`Consignment ${consignment.reference}, as of ${today}:\n${lines}\nSold so far: ${totals.sold} (${formatMoney(totals.soldValue)}). Please let us know what has sold since.`, `Konsinyasi ${consignment.reference}, per ${today}:\n${lines}\nTerjual sejauh ini: ${totals.sold} (${formatMoney(totals.soldValue)}). Mohon kabari kami penjualan terbaru.`)
      : t(`Your goods with us, consignment ${consignment.reference}, as of ${today}:\n${lines}\nSold so far: ${totals.sold} (${formatMoney(totals.soldValue)}).`, `Barang titipan Anda, konsinyasi ${consignment.reference}, per ${today}:\n${lines}\nTerjual sejauh ini: ${totals.sold} (${formatMoney(totals.soldValue)}).`);
  };

  function actionPanel(consignment: Consignment) {
    if (!action || action.consignmentId !== consignment.id) return null;
    const lines = consignment.lines.filter((line) => lineLeft(line) > 0);
    const typed = typedQuantities(action);
    const units = Object.values(typed).reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
    let preview: SalePayload | null = null;
    if (action.kind === "sold" && consignment.direction === "out") {
      try {
        preview = consignmentSalePayload("preview", consignment, lineQuantities(consignment, typed), action.method, { taxPct: settings.taxPct, roundingStep: settings.roundingStep, paid: !action.payLater, dueOn: null });
      } catch {
        preview = null;
      }
    }
    const billTotal = consignment.lines.reduce((sum, line) => sum + (typed[line.id] || 0) * line.unitPrice, 0);
    const title = action.kind === "returned"
      ? (consignment.direction === "out" ? t("What came back from the partner", "Barang yang kembali dari mitra") : t("What goes back to the supplier", "Barang yang dikembalikan ke pemasok"))
      : (consignment.direction === "out" ? t("What the partner sold and pays for", "Yang terjual dan dibayar mitra") : t("What sold of the supplier's goods", "Barang pemasok yang terjual"));
    return (
      <form className="mt-4 rounded-2xl border border-ink/10 bg-white/60 p-4" onSubmit={(event) => void handleAction(event, consignment)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          <button className={`${rowActionClass} text-ink hover:bg-white`} onClick={() => setAction({ ...action, quantities: Object.fromEntries(lines.map((line) => [line.id, String(lineLeft(line))])) })} type="button">{t("All that is left", "Semua sisa")}</button>
        </div>
        <div className="mt-3 space-y-2">
          {lines.map((line) => (
            <label className="flex items-center justify-between gap-3 text-sm" key={line.id}>
              <span className="min-w-0">
                <span className="block truncate text-ink">{line.productName}</span>
                <span className="text-xs text-muted">{t(`${lineLeft(line)} left`, `sisa ${lineLeft(line)}`)}{consignment.direction === "in" ? t(` · ${Math.max(0, productOf(line.productId)?.stock ?? 0)} on the shelf`, ` · ${Math.max(0, productOf(line.productId)?.stock ?? 0)} di stok`) : ""}</span>
              </span>
              <input aria-label={t(`How many ${line.productName}`, `Jumlah ${line.productName}`)} className="field w-20 px-2 py-1.5 text-right text-sm outline-none" max={lineLeft(line)} min="0" placeholder="0" step="1" type="number" value={action.quantities[line.id] ?? ""} onChange={(event) => setAction({ ...action, quantities: { ...action.quantities, [line.id]: event.target.value } })} />
            </label>
          ))}
        </div>

        {action.kind === "sold" && consignment.direction === "out" ? (
          <div className="mt-4 space-y-3 border-t border-ink/10 pt-3">
            <div className="segmented flex text-sm" role="group" aria-label={t("Payment", "Pembayaran")}>
              <button aria-pressed={!action.payLater} className="flex-1 px-3 py-2" onClick={() => setAction({ ...action, payLater: false })} type="button">{t("Paid now", "Dibayar sekarang")}</button>
              <button aria-pressed={action.payLater} className="flex-1 px-3 py-2" onClick={() => setAction({ ...action, payLater: true })} type="button">{t("Pay later", "Bayar nanti")}</button>
            </div>
            {action.payLater ? (
              <label className="block text-xs font-semibold text-muted">{t("Promised by (optional)", "Janji bayar (opsional)")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" type="date" value={action.dueOn} onChange={(event) => setAction({ ...action, dueOn: event.target.value })} /></label>
            ) : (
              <label className="block text-xs font-semibold text-muted">{t("Paid by", "Dibayar dengan")}<select className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" value={action.method} onChange={(event) => setAction({ ...action, method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
            )}
            {preview ? (
              <div className="rounded-xl bg-success-soft px-3 py-2 text-xs text-success">
                <p className="font-semibold">{t(`${units} sold · ${formatMoney(preview.total)} to collect`, `${units} terjual · ${formatMoney(preview.total)} ditagih`)}</p>
                {preview.tax || preview.rounding ? <p className="mt-0.5">{t(`Includes tax ${formatMoney(preview.tax ?? 0)}${preview.rounding ? ` and rounding ${formatMoney(preview.rounding)}` : ""}`, `Termasuk pajak ${formatMoney(preview.tax ?? 0)}${preview.rounding ? ` dan pembulatan ${formatMoney(preview.rounding)}` : ""}`)}</p> : null}
                <p className="mt-0.5">{action.payLater ? t("It goes on the Debts page as owed by the partner.", "Masuk ke halaman Utang piutang sebagai piutang mitra.") : t("Recorded as a sale to the partner, with a receipt.", "Dicatat sebagai penjualan ke mitra, dengan struk.")}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        {action.kind === "sold" && consignment.direction === "in" ? (
          <div className="mt-4 space-y-3 border-t border-ink/10 pt-3">
            <label className="block text-xs font-semibold text-muted">{t("Pay the supplier by (optional)", "Bayar ke pemasok paling lambat (opsional)")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" type="date" value={action.dueOn} onChange={(event) => setAction({ ...action, dueOn: event.target.value })} /></label>
            {billTotal > 0 ? <p className="rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{t(`A bill of ${formatMoney(billTotal)} to ${consignment.partyName} goes on the Debts page.`, `Tagihan ${formatMoney(billTotal)} ke ${consignment.partyName} masuk ke halaman Utang piutang.`)}</p> : null}
            <p className="text-xs text-muted">{t("The POS already took these off the shelf when they sold. This only records what you owe.", "Kasir sudah mengurangi stok saat barang terjual. Ini hanya mencatat utang ke pemasok.")}</p>
          </div>
        ) : null}

        {action.kind === "returned" ? <p className="mt-3 text-xs text-muted">{consignment.direction === "out" ? t("They go back on the shelf.", "Barang kembali ke stok.") : t("They come off the shelf.", "Barang keluar dari stok.")}</p> : null}

        <div className="mt-4 flex gap-2">
          <button className="primary-btn flex-1 py-2.5 text-sm" disabled={isSaving || units <= 0} type="submit">{action.kind === "returned" ? t("Record return", "Catat pengembalian") : consignment.direction === "out" ? t("Record sale", "Catat penjualan") : t("Record and add bill", "Catat dan buat tagihan")}</button>
          <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => setAction(null)} type="button">{t("Cancel", "Batal")}</button>
        </div>
      </form>
    );
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Consignment", "Konsinyasi")} subtitle={t("Goods left with partners to sell, and suppliers' goods you sell for them", "Barang titip jual di mitra, dan barang titipan pemasok")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Stock", "Stok")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Consignment", "Konsinyasi")}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {lastSaleId ? <Link className="pill bg-success-soft text-success hover:underline" href={`/sales/${lastSaleId}`}>{t("Open the receipt", "Buka struk")}</Link> : null}
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>
          </div>

          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="inset-panel p-4">
              <p className="text-xs font-semibold text-muted">{t("Ours with partners", "Barang kita di mitra")}</p>
              <p className="mt-1 text-xl font-semibold">{t(`${outSummary.units} items · ${formatMoney(outSummary.value)}`, `${outSummary.units} barang · ${formatMoney(outSummary.value)}`)}</p>
              <p className="mt-1 text-xs text-muted">{t("At the partners' prices, not sold yet", "Dengan harga mitra, belum terjual")}</p>
            </div>
            <div className="inset-panel p-4">
              <p className="text-xs font-semibold text-muted">{t("Suppliers' goods here", "Titipan pemasok di toko")}</p>
              <p className="mt-1 text-xl font-semibold">{t(`${inSummary.units} items · ${formatMoney(inSummary.value)}`, `${inSummary.units} barang · ${formatMoney(inSummary.value)}`)}</p>
              <p className="mt-1 text-xs text-muted">{t("What you would owe if it all sold", "Yang harus dibayar jika semua terjual")}</p>
            </div>
          </div>

          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="segmented flex text-sm" role="group" aria-label={t("Which consignment", "Jenis konsinyasi")}>
              <button aria-pressed={tab === "out"} className="px-4 py-2" onClick={() => switchTab("out")} type="button">{t("Left with partners", "Titip jual ke mitra")}</button>
              <button aria-pressed={tab === "in"} className="px-4 py-2" onClick={() => switchTab("in")} type="button">{t("From suppliers", "Titipan pemasok")}</button>
            </div>
            {settledCount > 0 ? (
              <label className="flex items-center gap-2 text-sm font-semibold text-muted">
                <input checked={showSettled} type="checkbox" onChange={(event) => setShowSettled(event.target.checked)} />
                {t(`Show settled (${settledCount})`, `Tampilkan yang selesai (${settledCount})`)}
              </label>
            ) : null}
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{tab === "out"
            ? t("Perfume left with a shop or reseller to sell. It comes off your shelf when it goes. When they pay for what sold, record it here as a sale to them; what did not sell comes back to the shelf.", "Parfum yang dititipkan ke toko atau reseller untuk dijual. Stok berkurang saat barang dikirim. Saat mitra membayar yang terjual, catat di sini sebagai penjualan ke mereka; yang tidak laku kembali ke stok.")
            : t("A supplier's goods left with you to sell. They are on your shelf and the POS sells them as usual. Record what sold to add a bill for the supplier, and give back what did not sell.", "Barang pemasok yang dititipkan untuk dijual. Barang masuk stok dan dijual lewat kasir seperti biasa. Catat yang terjual untuk membuat tagihan ke pemasok, dan kembalikan yang tidak laku.")}</p>

          <div className="space-y-4">
            {shown.length === 0 ? <p className="inset-panel p-8 text-sm text-muted">{tab === "out" ? t("Nothing is with a partner. Record goods you leave with one using the form.", "Tidak ada barang di mitra. Catat barang yang dititipkan lewat formulir.") : t("No supplier's goods are here. Record goods a supplier leaves using the form.", "Tidak ada titipan pemasok. Catat barang titipan lewat formulir.")}</p> : shown.map((consignment) => {
              const totals = consignmentTotals(consignment);
              const untouched = consignment.lines.every((line) => line.sold === 0 && line.returned === 0);
              const lineName = (lineId: string) => consignment.lines.find((line) => line.id === lineId)?.productName ?? "";
              return (
                <article className="inset-panel p-4 sm:p-5" key={consignment.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{consignment.reference} · {consignment.partyName || t("Deleted", "Terhapus")}</p>
                      <p className="mt-1 text-xs text-muted">{tab === "out" ? t(`Left on ${shownDate(consignment.startedOn)}`, `Dititipkan ${shownDate(consignment.startedOn)}`) : t(`Received on ${shownDate(consignment.startedOn)}`, `Diterima ${shownDate(consignment.startedOn)}`)}{consignment.note ? ` · ${consignment.note}` : ""}</p>
                    </div>
                    <span className={`pill ${consignment.closedAt ? "bg-white/70 text-muted" : "bg-success-soft text-success"}`}>{consignment.closedAt ? t("Settled", "Selesai") : t("Open", "Berjalan")}</span>
                  </div>

                  <div className="mt-4 overflow-x-auto">
                    <div className="min-w-[420px] text-sm">
                      <div className="grid grid-cols-[minmax(100px,1fr)_96px_48px_48px_56px_48px] gap-1.5 border-b border-ink/10 pb-2 text-[10px] font-bold uppercase tracking-[0.08em] text-muted">
                        <span>{t("Product", "Produk")}</span>
                        <span className="text-right">{tab === "out" ? t("They pay", "Harga mitra") : t("We pay", "Harga beli")}</span>
                        <span className="text-right">{tab === "out" ? t("Left", "Titip") : t("In", "Masuk")}</span>
                        <span className="text-right">{t("Sold", "Laku")}</span>
                        <span className="text-right">{t("Back", "Kembali")}</span>
                        <span className="text-right">{t("Still", "Sisa")}</span>
                      </div>
                      {consignment.lines.map((line) => (
                        <div className="grid grid-cols-[minmax(100px,1fr)_96px_48px_48px_56px_48px] gap-1.5 border-b border-ink/10 py-2 last:border-0" key={line.id}>
                          <span className="truncate text-ink">{line.productName}</span>
                          <span className="text-right">{formatMoney(line.unitPrice)}</span>
                          <span className="text-right">{line.quantity}</span>
                          <span className="text-right">{line.sold}</span>
                          <span className="text-right">{line.returned}</span>
                          <span className={`text-right font-semibold ${lineLeft(line) > 0 ? "text-ink" : "text-muted"}`}>{lineLeft(line)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <p className="mt-3 text-xs text-muted">{tab === "out"
                    ? t(`Still with ${consignment.partyName}: ${totals.left} (${formatMoney(totals.leftValue)}) · sold ${totals.sold} (${formatMoney(totals.soldValue)})`, `Masih di ${consignment.partyName}: ${totals.left} (${formatMoney(totals.leftValue)}) · terjual ${totals.sold} (${formatMoney(totals.soldValue)})`)
                    : t(`Still theirs: ${totals.left} (${formatMoney(totals.leftValue)}) · sold and billed ${totals.sold} (${formatMoney(totals.soldValue)})`, `Masih titipan: ${totals.left} (${formatMoney(totals.leftValue)}) · terjual dan ditagihkan ${totals.sold} (${formatMoney(totals.soldValue)})`)}</p>

                  <div className="mt-3 flex flex-wrap gap-1">
                    {!consignment.closedAt ? (
                      <>
                        <button className={`${rowActionClass} bg-brand-soft text-brand-strong hover:bg-white`} onClick={() => startAction(consignment, "sold")} type="button">{t("Record sold", "Catat terjual")}</button>
                        <button className={`${rowActionClass} text-ink hover:bg-white`} onClick={() => startAction(consignment, "returned")} type="button">{tab === "out" ? t("Record returned", "Catat kembali") : t("Give back", "Kembalikan")}</button>
                      </>
                    ) : null}
                    <a className={`${rowActionClass} text-ink hover:bg-white`} href={whatsappLink(consignment.partyPhone, statement(consignment))} rel="noopener noreferrer" target="_blank">WhatsApp</a>
                    {consignment.moves.length > 0 ? <button aria-expanded={historyOpen === consignment.id} className={`${rowActionClass} text-ink hover:bg-white`} onClick={() => setHistoryOpen(historyOpen === consignment.id ? null : consignment.id)} type="button">{t(`History (${consignment.moves.length})`, `Riwayat (${consignment.moves.length})`)}</button> : null}
                    {untouched ? (confirmingDelete === consignment.id ? (
                      <>
                        <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(consignment)} type="button">{t("Confirm delete", "Konfirmasi hapus")}</button>
                        <button className={`${rowActionClass} text-muted hover:bg-white`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                      </>
                    ) : <button aria-label={t(`Delete ${consignment.reference}`, `Hapus ${consignment.reference}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(consignment.id)} type="button">{t("Delete", "Hapus")}</button>) : null}
                  </div>

                  {actionPanel(consignment)}

                  {historyOpen === consignment.id ? (
                    <ul className="mt-4 space-y-1 border-t border-ink/10 pt-3 text-xs">
                      {consignment.moves.map((move) => (
                        <li className="flex flex-wrap items-center justify-between gap-2" key={move.id}>
                          <span className="text-muted">{formatDate(move.createdAt, { dateStyle: "medium" })} · {move.kind === "sold" ? t("sold", "terjual") : t("given back", "dikembalikan")} {move.quantity}× {lineName(move.lineId)}</span>
                          {move.saleId ? <Link className="font-semibold text-brand-strong hover:underline" href={`/sales/${move.saleId}`}>{t("Receipt", "Struk")}</Link> : move.payableId ? <Link className="font-semibold text-brand-strong hover:underline" href="/debts">{t("Bill", "Tagihan")}</Link> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleCreate(event)}>
          <h2 className="text-xl font-semibold text-ink">{tab === "out" ? t("Leave goods with a partner", "Titip barang ke mitra") : t("Goods from a supplier", "Terima titipan pemasok")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{tab === "out" ? t("Stock goes down now. The price is what the partner pays you for each one that sells.", "Stok berkurang sekarang. Harga adalah yang dibayar mitra untuk setiap barang yang laku.") : t("Stock goes up now. The price is what you pay the supplier for each one that sells, and becomes the product's cost (HPP).", "Stok bertambah sekarang. Harga adalah yang Anda bayar ke pemasok untuk setiap barang yang laku, dan menjadi HPP produk.")}</p>
          <div className="mt-5 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {tab === "out" ? t("Partner (a customer)", "Mitra (pelanggan)") : t("Supplier", "Pemasok")}
              <select required className="input-field" value={form.partyId} onChange={(event) => setForm({ ...form, partyId: event.target.value })}>
                <option value="">{tab === "out" ? t("Choose who holds the goods", "Pilih penerima titipan") : t("Choose the supplier", "Pilih pemasok")}</option>
                {parties.map((party) => <option key={party.id} value={party.id}>{party.name}</option>)}
              </select>
            </label>
            {parties.length === 0 ? <p className="text-xs text-muted">{tab === "out" ? <>{t("Add the shop or reseller on the ", "Tambahkan toko atau reseller di halaman ")}<Link className="font-semibold text-brand-strong hover:underline" href="/customers">{t("Customers", "Pelanggan")}</Link>{t(" page first.", " terlebih dahulu.")}</> : <>{t("Add the supplier on the ", "Tambahkan pemasok di halaman ")}<Link className="font-semibold text-brand-strong hover:underline" href="/suppliers">{t("Suppliers", "Pemasok")}</Link>{t(" page first.", " terlebih dahulu.")}</>}</p> : null}

            <div className="space-y-3">
              {form.lines.map((line, index) => {
                const product = productOf(line.productId);
                return (
                  <div className="rounded-2xl border border-ink/10 bg-white/50 p-3" key={line.key}>
                    <div className="flex items-center gap-2">
                      <select aria-label={t(`Product ${index + 1}`, `Produk ${index + 1}`)} className="field min-w-0 flex-1 px-2 py-1.5 text-sm outline-none" value={line.productId} onChange={(event) => chooseProduct(line.key, event.target.value)}>
                        <option value="">{t("Choose a product", "Pilih produk")}</option>
                        {products.map((row) => <option key={row.id} value={row.id}>{row.name}{tab === "out" ? ` · ${t(`${row.stock} on the shelf`, `stok ${row.stock}`)}` : ""}</option>)}
                      </select>
                      {form.lines.length > 1 ? <button aria-label={t(`Remove product ${index + 1}`, `Hapus produk ${index + 1}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setForm({ ...form, lines: form.lines.filter((row) => row.key !== line.key) })} type="button">×</button> : null}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <label className="block text-xs font-semibold text-muted">{t("How many", "Jumlah")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" max={tab === "out" && product ? Math.max(0, product.stock) : undefined} min="1" step="1" type="number" value={line.quantity} onChange={(event) => setLine(line.key, { quantity: event.target.value })} /></label>
                      <label className="block text-xs font-semibold text-muted">{t("Price each", "Harga per pcs")} ({currency})<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" min="0" step="any" type="number" value={line.unitPrice} onChange={(event) => setLine(line.key, { unitPrice: event.target.value })} /></label>
                    </div>
                    {product && tab === "out" && product.price > 0 ? <p className="mt-1 text-xs text-muted">{t(`Normal price ${formatMoney(product.price)}`, `Harga normal ${formatMoney(product.price)}`)}</p> : null}
                  </div>
                );
              })}
              <button className="secondary-btn w-full py-2 text-sm" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })} type="button">{t("Add another product", "Tambah produk lain")}</button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {tab === "out" ? t("Left on", "Tanggal titip") : t("Received on", "Tanggal terima")}
                <input className="input-field" type="date" value={form.startedOn} onChange={(event) => setForm({ ...form, startedOn: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Note", "Catatan")}
                <input className="input-field" placeholder={t("optional", "opsional")} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </label>
            </div>
            {formTotal > 0 ? <p className="rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{tab === "out" ? t(`Worth ${formatMoney(formTotal)} if it all sells.`, `Senilai ${formatMoney(formTotal)} jika semua laku.`) : t(`You would owe ${formatMoney(formTotal)} if it all sells.`, `Utang ${formatMoney(formTotal)} jika semua laku.`)}</p> : null}
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{tab === "out" ? t("Record consignment out", "Catat titip jual") : t("Record goods received", "Catat titipan masuk")}</button>
          <p className="mt-3 text-xs leading-5 text-muted">{t("A consignment can be deleted while nothing has been sold or given back; its stock goes back to how it was.", "Konsinyasi bisa dihapus selama belum ada yang terjual atau dikembalikan; stoknya kembali seperti semula.")}</p>
        </form>
      </div>
    </main>
  );
}
