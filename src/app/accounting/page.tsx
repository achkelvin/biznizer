"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { accountByKey, ACCOUNTS, type AccountKey } from "@/lib/accounting/accounts";
import { balanceSheet, balancesAt, buildJournal, cashFlow, entriesBetween, ledger, profitAndLoss, stockCheck, trialBalance, type AccountingSources, type CashFlowRow, type StatementRow } from "@/lib/accounting/journal";
import { getAccountingSources, saveJournalEntry } from "@/lib/accounting/repository";
import { refreshCatalog } from "@/lib/catalog/repository";
import { getConsignments, lineLeft } from "@/lib/consignment/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getMaterials } from "@/lib/materials/repository";
import { downloadCsv } from "@/lib/reports/csv";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Tab = "balance" | "profit" | "cash" | "trial" | "journal" | "ledger";
type Preset = "this_month" | "last_month" | "this_year" | "last_year" | "all" | "custom";

const pad = (value: number) => String(value).padStart(2, "0");
const round = (value: number) => Math.round(value * 100) / 100;

/** The first and last day (YYYY-MM-DD, both included) of a quick period. */
function presetRange(preset: Exclude<Preset, "custom">, today: string, firstDay: string) {
  const [year, month] = today.split("-").map(Number);
  // Day 0 of the next month is the last day of this one.
  const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate();
  switch (preset) {
    case "this_month":
      return { from: `${year}-${pad(month)}-01`, to: today };
    case "last_month": {
      const y = month === 1 ? year - 1 : year;
      const m = month === 1 ? 12 : month - 1;
      return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
    }
    case "this_year":
      return { from: `${year}-01-01`, to: today };
    case "last_year":
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    default:
      return { from: firstDay < today ? firstDay : today, to: today };
  }
}

const tabs: Array<{ key: Tab; label: Text }> = [
  { key: "balance", label: text("Balance sheet", "Neraca") },
  { key: "profit", label: text("Profit and loss", "Laba rugi") },
  { key: "cash", label: text("Cash flow", "Arus kas") },
  { key: "trial", label: text("Trial balance", "Neraca saldo") },
  { key: "journal", label: text("Journal", "Jurnal") },
  { key: "ledger", label: text("Ledger", "Buku besar") },
];

const presets: Array<{ key: Exclude<Preset, "custom">; label: Text }> = [
  { key: "this_month", label: text("This month", "Bulan ini") },
  { key: "last_month", label: text("Last month", "Bulan lalu") },
  { key: "this_year", label: text("This year", "Tahun ini") },
  { key: "last_year", label: text("Last year", "Tahun lalu") },
  { key: "all", label: text("Everything", "Semua") },
];

export default function AccountingPage() {
  const { formatMoney, formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [sources, setSources] = useState<AccountingSources | null>(null);
  const [onHand, setOnHand] = useState({ goods: 0, materials: 0 });
  const [today, setToday] = useState("");
  const [tab, setTab] = useState<Tab>("balance");
  const [preset, setPreset] = useState<Preset>("this_month");
  const [range, setRange] = useState({ from: "", to: "" });
  const [ledgerAccount, setLedgerAccount] = useState<AccountKey>("cash");
  const [journalLimit, setJournalLimit] = useState(100);
  const [correction, setCorrection] = useState<{ reason: "opening" | "difference"; date: string } | null>(null);
  const [status, setStatus] = useState<Text>(text("Opening the books...", "Membuka pembukuan..."));
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, data, catalog, materials, consignments] = await Promise.all([getCurrentUserRole(), getAccountingSources(), refreshCatalog(), getMaterials(), getConsignments()]);
      setRole(currentRole);
      setSources(data);
      // Stock on hand at today's cost, to check the stock accounts against. Our goods left with
      // partners are still our stock; a supplier's consigned goods on the shelf are not.
      const costOf = new Map(catalog.map((product) => [product.id, product.cost ?? 0]));
      const consigned = consignments.reduce((sum, consignment) => sum + consignment.lines.reduce((lineSum, line) => lineSum + (consignment.direction === "out" ? 1 : -1) * lineLeft(line) * (costOf.get(line.productId) ?? 0), 0), 0);
      setOnHand({
        goods: catalog.reduce((sum, product) => sum + Math.max(0, product.stock) * (product.cost ?? 0), 0) + consigned,
        materials: materials.reduce((sum, material) => sum + Math.max(0, material.stock) * material.avgCost, 0),
      });
      const now = localDateKey(new Date());
      setToday(now);
      setRange((current) => (current.to ? current : presetRange("this_month", now, now)));
      setStatus(message ?? text("Books up to date", "Pembukuan terbaru"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not open the books.", "Gagal membuka pembukuan."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const journal = useMemo(() => (sources ? buildJournal(sources) : []), [sources]);
  const firstDay = journal[0]?.date ?? today;

  if (role !== "owner") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Accounting", "Akuntansi")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("The books show the owner's capital and drawings, so they are for the owner only.", "Pembukuan memuat modal dan prive pemilik, jadi hanya untuk pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const { from, to } = range;
  const ready = Boolean(sources && from && to);
  const name = (account: AccountKey) => tx(accountByKey.get(account)?.name ?? text(account));
  const code = (account: AccountKey) => accountByKey.get(account)?.code ?? "";
  const dateText = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });
  const periodText = from === to ? dateText(to) : `${dateText(from)} – ${dateText(to)}`;

  function choosePreset(next: Exclude<Preset, "custom">) {
    setPreset(next);
    setRange(presetRange(next, today, firstDay));
    setJournalLimit(100);
  }

  // ---------- The numbers for the open tab ----------
  const sheet = ready ? balanceSheet(journal, to) : null;
  const profit = ready ? profitAndLoss(journal, from, to) : null;
  const flow = ready ? cashFlow(journal, from, to) : null;
  const trial = ready ? trialBalance(journal, to) : null;
  const book = ready ? ledger(journal, ledgerAccount, from, to) : null;
  const inRange = ready ? entriesBetween(journal, from, to).reverse() : [];
  const check = ready && to >= today ? stockCheck(journal, today, onHand) : null;
  const needsCorrection = check ? Math.abs(check.goods.difference) >= 1 || Math.abs(check.materials.difference) >= 1 : false;
  const hasOpening = Boolean(sources?.manualEntries.some((entry) => entry.kind === "opening" || (entry.kind === "correction" && entry.lines.some((line) => line.account === "opening_balances"))));
  const cashAtEnd = ready ? balancesAt(journal, to) : new Map<AccountKey, number>();

  const statement = (rows: StatementRow[]) => rows.map((row) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm" key={row.account}>
      <span><span className="mr-2 font-mono text-[11px] text-subtle">{code(row.account)}</span>{name(row.account)}</span>
      <span className={row.amount < 0 ? "text-brand-strong" : ""}>{formatMoney(row.amount)}</span>
    </div>
  ));
  const total = (label: string, value: number, strong = false) => (
    <div className={`flex justify-between gap-4 border-t border-ink/10 pt-2 ${strong ? "text-lg font-semibold" : "text-sm font-semibold"}`}><span>{label}</span><span className={value < 0 ? "text-brand-strong" : ""}>{formatMoney(value)}</span></div>
  );
  const heading = (label: string) => <h3 className="mb-1 mt-5 text-[11px] font-bold uppercase tracking-[0.16em] text-subtle first:mt-0">{label}</h3>;
  const flowRows = (rows: CashFlowRow[]) => rows.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : rows.map((row) => (
    <div className="flex justify-between gap-4 py-1.5 text-sm" key={row.key}><span>{tx(row.label)}</span><span className={row.amount < 0 ? "text-brand-strong" : "text-success"}>{row.amount > 0 ? "+" : ""}{formatMoney(row.amount)}</span></div>
  ));

  async function saveCorrection() {
    if (!check || !correction) return;
    const counter: AccountKey = correction.reason === "opening" ? "opening_balances" : "stock_differences";
    const lines: Array<{ account: AccountKey; debit: number; credit: number; note: string }> = [];
    const add = (account: AccountKey, difference: number) => {
      if (Math.abs(difference) < 1) return;
      lines.push({ account, debit: difference > 0 ? difference : 0, credit: difference < 0 ? -difference : 0, note: "" });
      lines.push({ account: counter, debit: difference < 0 ? -difference : 0, credit: difference > 0 ? difference : 0, note: "" });
    };
    add("inventory_goods", check.goods.difference);
    add("inventory_materials", check.materials.difference);
    setIsSaving(true);
    setStatus(text("Correcting the books...", "Membetulkan pembukuan..."));
    try {
      await saveJournalEntry({ date: correction.date, description: correction.reason === "opening" ? t("Opening stock", "Stok awal") : t("Stock brought in line with stock on hand", "Stok disesuaikan dengan stok fisik"), kind: correction.reason === "opening" ? "opening" : "correction", lines });
      setCorrection(null);
      await load(text("Stock in the books now matches stock on hand.", "Stok di pembukuan sekarang sama dengan stok fisik."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save the entry.", "Gagal menyimpan jurnal."));
    } finally {
      setIsSaving(false);
    }
  }

  function exportCsv() {
    if (!ready || !sheet || !profit || !flow || !trial || !book) return;
    const file = `${tab}-${from}-${to}.csv`;
    if (tab === "balance") {
      downloadCsv(file, ["Section", "Code", "Account", "Amount (IDR)"], [
        ...sheet.assets.map((row) => ["Assets", code(row.account), name(row.account), row.amount]),
        ...sheet.liabilities.map((row) => ["Liabilities", code(row.account), name(row.account), row.amount]),
        ...sheet.equity.map((row) => ["Equity", code(row.account), name(row.account), row.amount]),
        ["Equity", "", t("Profit of earlier years", "Laba tahun-tahun lalu"), sheet.earlierProfit],
        ["Equity", "", t("Profit this year", "Laba tahun ini"), sheet.yearProfit],
      ]);
    } else if (tab === "profit") {
      downloadCsv(file, ["Section", "Code", "Account", "Amount (IDR)"], [
        ...profit.revenue.map((row) => ["Revenue", code(row.account), name(row.account), row.amount]),
        ...profit.costOfSales.map((row) => ["Cost of sales", code(row.account), name(row.account), row.amount]),
        ...profit.operating.map((row) => ["Operating expenses", code(row.account), name(row.account), row.amount]),
        ["Net profit", "", "", profit.netProfit],
      ]);
    } else if (tab === "cash") {
      downloadCsv(file, ["Section", "Line", "Amount (IDR)"], [
        ["Opening", "", flow.opening],
        ...[...flow.operating, ...flow.investing, ...flow.financing].map((row) => [row.section, tx(row.label), row.amount]),
        ["Closing", "", flow.closing],
      ]);
    } else if (tab === "trial") {
      downloadCsv(file, ["Code", "Account", "Debit (IDR)", "Credit (IDR)"], trial.rows.map((row) => [row.account.code, tx(row.account.name), row.debit, row.credit]));
    } else if (tab === "journal") {
      downloadCsv(file, ["Date", "Description", "Code", "Account", "Debit (IDR)", "Credit (IDR)"], [...inRange].reverse().flatMap((entry) => entry.lines.map((line) => [entry.date, tx(entry.description), code(line.account), name(line.account), line.debit, line.credit])));
    } else {
      downloadCsv(file, ["Date", "Description", "Debit (IDR)", "Credit (IDR)", "Balance (IDR)"], [["", t("Opening balance", "Saldo awal"), "", "", book.opening], ...book.rows.map((row) => [row.entry.date, tx(row.entry.description), row.debit, row.credit, row.balance])]);
    }
  }

  const tabTitle = tx(tabs.find((row) => row.key === tab)?.label ?? text(""));
  const asOfTabs = tab === "balance" || tab === "trial";

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={<Link className="nav-link" href="/accounting/entries">{t("Journal entries", "Entri jurnal")} →</Link>} subtitle={t("Books worked out from your sales, purchases and expenses", "Pembukuan dari penjualan, pembelian, dan biaya Anda")} title={t("Accounting", "Akuntansi")} />

      <div className="mx-auto max-w-6xl space-y-5 p-6 sm:p-10">
        <div className="no-print surface space-y-4 p-4 sm:p-5">
          <div aria-label={t("Report", "Laporan")} className="segmented flex flex-wrap text-sm" role="group">
            {tabs.map((row) => <button aria-pressed={tab === row.key} className="px-3 py-2" key={row.key} onClick={() => setTab(row.key)} type="button">{tx(row.label)}</button>)}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div aria-label={t("Period", "Periode")} className="segmented flex flex-wrap text-xs" role="group">
              {presets.map((row) => <button aria-pressed={preset === row.key} className="px-3 py-1.5" key={row.key} onClick={() => choosePreset(row.key)} type="button">{tx(row.label)}</button>)}
            </div>
            <label className="text-xs font-semibold">{t("From", "Dari")}<input className="field mt-1 block px-2 py-1.5 text-sm outline-none" max={to} type="date" value={from} onChange={(event) => { setPreset("custom"); setRange({ from: event.target.value, to }); }} /></label>
            <label className="text-xs font-semibold">{t("To", "Sampai")}<input className="field mt-1 block px-2 py-1.5 text-sm outline-none" min={from} type="date" value={to} onChange={(event) => { setPreset("custom"); setRange({ from, to: event.target.value }); }} /></label>
            <div className="ml-auto flex gap-2">
              <button className="secondary-btn px-3 py-2 text-xs" onClick={() => window.print()} type="button">{t("Print", "Cetak")}</button>
              <button className="secondary-btn px-3 py-2 text-xs" disabled={!ready} onClick={exportCsv} type="button">{t("Download CSV", "Unduh CSV")}</button>
            </div>
          </div>
          <p aria-live="polite" className="text-xs text-muted">{tx(status)}</p>
        </div>

        <section className="surface p-5 sm:p-8">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-2 border-b border-ink/10 pb-4">
            <h2 className="text-2xl font-semibold tracking-tight">{tabTitle}</h2>
            <p className="text-sm text-muted">{to ? (asOfTabs ? t(`As of ${dateText(to)}`, `Per ${dateText(to)}`) : periodText) : ""}</p>
          </div>

          {!ready ? <p className="text-sm text-muted">{tx(status)}</p> : null}

          {ready && tab === "balance" && sheet ? (
            <>
              <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
                <div>
                  {heading(t("Assets", "Aset"))}
                  {sheet.assets.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : statement(sheet.assets)}
                  {total(t("Total assets", "Total aset"), sheet.totalAssets, true)}
                </div>
                <div>
                  {heading(t("Liabilities", "Kewajiban"))}
                  {sheet.liabilities.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : statement(sheet.liabilities)}
                  {total(t("Total liabilities", "Total kewajiban"), sheet.totalLiabilities)}
                  {heading(t("Equity", "Ekuitas"))}
                  {statement(sheet.equity)}
                  <div className="flex justify-between gap-4 py-1.5 text-sm"><span>{t("Profit of earlier years", "Laba tahun-tahun lalu")}</span><span className={sheet.earlierProfit < 0 ? "text-brand-strong" : ""}>{formatMoney(sheet.earlierProfit)}</span></div>
                  <div className="flex justify-between gap-4 py-1.5 text-sm"><span>{t(`Profit this year (${to.slice(0, 4)})`, `Laba tahun ini (${to.slice(0, 4)})`)}</span><span className={sheet.yearProfit < 0 ? "text-brand-strong" : ""}>{formatMoney(sheet.yearProfit)}</span></div>
                  {total(t("Total equity", "Total ekuitas"), sheet.totalEquity)}
                  {total(t("Liabilities and equity", "Kewajiban dan ekuitas"), round(sheet.totalLiabilities + sheet.totalEquity), true)}
                </div>
              </div>
              <p className={`mt-6 rounded-xl px-3 py-2 text-xs ${Math.abs(sheet.difference) < 0.01 ? "bg-success-soft text-success" : "bg-danger-soft text-brand-strong"}`}>{Math.abs(sheet.difference) < 0.01 ? t("Balanced: assets equal liabilities plus equity.", "Seimbang: aset sama dengan kewajiban ditambah ekuitas.") : t(`Not balanced by ${formatMoney(sheet.difference)}.`, `Tidak seimbang sebesar ${formatMoney(sheet.difference)}.`)}</p>

              {check ? (
                <div className="no-print mt-6 inset-panel p-4 text-sm">
                  <p className="font-semibold">{t("Stock check", "Cek stok")}</p>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {([["goods", t("Perfumes", "Parfum"), check.goods], ["materials", t("Materials", "Bahan baku"), check.materials]] as const).map(([key, label, row]) => (
                      <div className="rounded-xl bg-white/50 p-3 text-xs" key={key}>
                        <p className="font-semibold text-ink">{label}</p>
                        <p className="mt-1 text-muted">{t("In the books", "Di pembukuan")}: {formatMoney(row.books)} · {t("on hand at today's cost", "stok fisik nilai HPP hari ini")}: {formatMoney(row.onHand)}</p>
                        <p className={`mt-1 font-semibold ${Math.abs(row.difference) < 1 ? "text-success" : "text-brand-strong"}`}>{Math.abs(row.difference) < 1 ? t("Matches", "Sesuai") : t(`Difference ${formatMoney(row.difference)}`, `Selisih ${formatMoney(row.difference)}`)}</p>
                      </div>
                    ))}
                  </div>
                  {needsCorrection ? (
                    correction ? (
                      <div className="mt-3 space-y-3 rounded-xl border border-danger-line bg-danger-soft p-3">
                        <fieldset className="space-y-1.5">
                          <legend className="text-xs font-semibold">{t("Where does the difference come from?", "Dari mana selisihnya?")}</legend>
                          <label className="flex items-start gap-2 text-xs"><input checked={correction.reason === "opening"} name="correction-reason" type="radio" onChange={() => setCorrection({ reason: "opening", date: firstDay })} />{t("Stock that was there before the records started (opening stock). Booked to opening balances; profit does not change.", "Stok yang sudah ada sebelum pencatatan dimulai (stok awal). Dicatat ke saldo awal; laba tidak berubah.")}</label>
                          <label className="flex items-start gap-2 text-xs"><input checked={correction.reason === "difference"} name="correction-reason" type="radio" onChange={() => setCorrection({ reason: "difference", date: today })} />{t("Cost changes or stock changes that were not recorded. Booked to stock differences; it changes profit.", "Perubahan HPP atau stok yang tidak tercatat. Dicatat ke selisih stok; laba berubah.")}</label>
                        </fieldset>
                        <label className="block text-xs font-semibold">{t("Date of the entry", "Tanggal jurnal")}<input className="field mt-1 block px-2 py-1.5 text-sm outline-none" type="date" value={correction.date} onChange={(event) => setCorrection({ ...correction, date: event.target.value })} /></label>
                        <div className="flex gap-2">
                          <button className="primary-btn px-3 py-2 text-xs" disabled={isSaving || !correction.date} onClick={() => void saveCorrection()} type="button">{t("Save the entry", "Simpan jurnal")}</button>
                          <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setCorrection(null)} type="button">{t("Cancel", "Batal")}</button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <p className="text-xs leading-5 text-muted">{hasOpening ? t("The books follow every recorded change at cost. A difference usually means a product's cost (HPP) was changed, or stock changed without a record.", "Pembukuan mengikuti setiap perubahan tercatat dengan nilai HPP. Selisih biasanya karena HPP produk diubah, atau stok berubah tanpa catatan.") : t("Stock that was already there before you started using Biznizer is not in the books yet. Record it once as opening stock.", "Stok yang sudah ada sebelum memakai Biznizer belum masuk pembukuan. Catat sekali sebagai stok awal.")}</p>
                        <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setCorrection(hasOpening ? { reason: "difference", date: today } : { reason: "opening", date: firstDay })} type="button">{t("Correct the books", "Betulkan pembukuan")}</button>
                      </div>
                    )
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {ready && tab === "profit" && profit ? (
            <div className="max-w-2xl">
              {heading(t("Revenue", "Pendapatan"))}
              {profit.revenue.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : statement(profit.revenue)}
              {total(t("Total revenue", "Total pendapatan"), profit.totalRevenue)}
              {heading(t("Cost of sales", "Harga pokok"))}
              {profit.costOfSales.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : statement(profit.costOfSales)}
              {total(t("Total cost of sales", "Total harga pokok"), profit.totalCostOfSales)}
              <div className="mt-3 flex justify-between gap-4 rounded-xl bg-white/50 px-3 py-2 text-sm font-semibold"><span>{t("Gross profit", "Laba kotor")}{profit.totalRevenue > 0 ? <span className="ml-2 font-normal text-muted">{Math.round((profit.grossProfit / profit.totalRevenue) * 100)}%</span> : null}</span><span>{formatMoney(profit.grossProfit)}</span></div>
              {heading(t("Operating expenses", "Biaya operasional"))}
              {profit.operating.length === 0 ? <p className="py-1.5 text-sm text-muted">—</p> : statement(profit.operating)}
              {total(t("Total operating expenses", "Total biaya operasional"), profit.totalOperating)}
              <div className={`mt-4 flex justify-between gap-4 rounded-xl px-3 py-3 text-lg font-semibold ${profit.netProfit >= 0 ? "bg-success-soft text-success" : "bg-danger-soft text-brand-strong"}`}><span>{profit.netProfit >= 0 ? t("Net profit", "Laba bersih") : t("Net loss", "Rugi bersih")}</span><span>{formatMoney(profit.netProfit)}</span></div>
              <p className="mt-4 text-xs leading-5 text-muted">{t("Sales are counted on the day they are made, paid or not. Tax collected (PPN) is not revenue: it is owed to the tax office and shows on the balance sheet.", "Penjualan dihitung pada hari terjadi, sudah dibayar atau belum. Pajak yang dipungut (PPN) bukan pendapatan: itu utang ke kantor pajak dan tampil di neraca.")}</p>
            </div>
          ) : null}

          {ready && tab === "cash" && flow ? (
            <div className="max-w-2xl">
              <div className="flex justify-between gap-4 pb-2 text-sm font-semibold"><span>{t("Cash and bank at the start", "Kas dan bank di awal")}</span><span>{formatMoney(flow.opening)}</span></div>
              {heading(t("From running the shop", "Dari kegiatan usaha"))}
              {flowRows(flow.operating)}
              {heading(t("Equipment", "Peralatan"))}
              {flowRows(flow.investing)}
              {heading(t("Owner and loans", "Pemilik dan pinjaman"))}
              {flowRows(flow.financing)}
              {total(t("Change in cash and bank", "Perubahan kas dan bank"), flow.net)}
              {total(t("Cash and bank at the end", "Kas dan bank di akhir"), flow.closing, true)}
              <p className="mt-2 text-right text-xs text-muted">{name("cash")} {formatMoney(cashAtEnd.get("cash") ?? 0)} · {name("bank")} {formatMoney(cashAtEnd.get("bank") ?? 0)}</p>
              <p className="mt-4 text-xs leading-5 text-muted">{t("The owner's capital, and expenses recorded before they had a payment method, are counted as cash. Moving money between cash and bank is a journal entry and does not change the total.", "Modal pemilik, dan biaya yang dicatat sebelum ada metode bayar, dihitung sebagai kas. Memindahkan uang antara kas dan bank dicatat lewat entri jurnal dan tidak mengubah total.")}</p>
            </div>
          ) : null}

          {ready && tab === "trial" && trial ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead><tr className="border-b border-ink/15 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-subtle"><th className="py-2 pr-3" scope="col">{t("Code", "Kode")}</th><th className="py-2 pr-3" scope="col">{t("Account", "Akun")}</th><th className="py-2 pr-3 text-right" scope="col">Debit</th><th className="py-2 text-right" scope="col">{t("Credit", "Kredit")}</th></tr></thead>
                <tbody>
                  {trial.rows.map((row) => <tr className="border-b border-ink/10" key={row.account.key}><td className="py-2 pr-3 font-mono text-xs text-subtle">{row.account.code}</td><td className="py-2 pr-3">{tx(row.account.name)}</td><td className="py-2 pr-3 text-right">{row.debit ? formatMoney(row.debit) : ""}</td><td className="py-2 text-right">{row.credit ? formatMoney(row.credit) : ""}</td></tr>)}
                  <tr className="font-semibold"><td className="py-2 pr-3" colSpan={2}>Total</td><td className="py-2 pr-3 text-right">{formatMoney(trial.debit)}</td><td className="py-2 text-right">{formatMoney(trial.credit)}</td></tr>
                </tbody>
              </table>
            </div>
          ) : null}

          {ready && tab === "journal" ? (
            <div className="space-y-3">
              {inRange.length === 0 ? <p className="text-sm text-muted">{t("Nothing was recorded in this period.", "Tidak ada catatan di periode ini.")}</p> : inRange.slice(0, journalLimit).map((entry) => (
                <div className="inset-panel p-3" key={entry.id}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <p className="font-semibold">{entry.href ? <Link className="underline-offset-2 hover:underline" href={entry.href}>{tx(entry.description)}</Link> : tx(entry.description)}{entry.manualId ? <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-strong">{t("manual", "manual")}</span> : null}</p>
                    <p className="text-xs text-muted">{dateText(entry.date)}</p>
                  </div>
                  <table className="mt-2 w-full text-xs">
                    <tbody>
                      {entry.lines.map((line, index) => <tr className="border-t border-ink/5" key={index}><td className={`py-1 pr-2 ${line.credit ? "pl-6" : ""}`}><span className="mr-1.5 font-mono text-subtle">{code(line.account)}</span>{name(line.account)}</td><td className="w-28 py-1 pr-2 text-right">{line.debit ? formatMoney(line.debit) : ""}</td><td className="w-28 py-1 text-right">{line.credit ? formatMoney(line.credit) : ""}</td></tr>)}
                    </tbody>
                  </table>
                </div>
              ))}
              {inRange.length > journalLimit ? <button className="no-print secondary-btn px-4 py-2 text-sm" onClick={() => setJournalLimit(journalLimit + 100)} type="button">{t(`Show more (${inRange.length - journalLimit} left)`, `Tampilkan lagi (sisa ${inRange.length - journalLimit})`)}</button> : null}
            </div>
          ) : null}

          {ready && tab === "ledger" && book ? (
            <div>
              <label className="no-print mb-4 block max-w-sm text-sm font-semibold">
                {t("Account", "Akun")}
                <select className="input-field" value={ledgerAccount} onChange={(event) => setLedgerAccount(event.target.value as AccountKey)}>
                  {ACCOUNTS.map((account) => <option key={account.key} value={account.key}>{account.code} {tx(account.name)}</option>)}
                </select>
              </label>
              <p className="print-only mb-2 font-semibold">{code(ledgerAccount)} {name(ledgerAccount)}</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                  <thead><tr className="border-b border-ink/15 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-subtle"><th className="py-2 pr-3" scope="col">{t("Date", "Tanggal")}</th><th className="py-2 pr-3" scope="col">{t("Description", "Keterangan")}</th><th className="py-2 pr-3 text-right" scope="col">Debit</th><th className="py-2 pr-3 text-right" scope="col">{t("Credit", "Kredit")}</th><th className="py-2 text-right" scope="col">{t("Balance", "Saldo")}</th></tr></thead>
                  <tbody>
                    <tr className="border-b border-ink/10 text-muted"><td className="py-2 pr-3">{dateText(from)}</td><td className="py-2 pr-3">{t("Opening balance", "Saldo awal")}</td><td /><td /><td className="py-2 text-right">{formatMoney(book.opening)}</td></tr>
                    {book.rows.map((row, index) => <tr className="border-b border-ink/10" key={`${row.entry.id}-${index}`}><td className="py-2 pr-3 text-muted">{dateText(row.entry.date)}</td><td className="py-2 pr-3">{row.entry.href ? <Link className="underline-offset-2 hover:underline" href={row.entry.href}>{tx(row.entry.description)}</Link> : tx(row.entry.description)}</td><td className="py-2 pr-3 text-right">{row.debit ? formatMoney(row.debit) : ""}</td><td className="py-2 pr-3 text-right">{row.credit ? formatMoney(row.credit) : ""}</td><td className="py-2 text-right font-semibold">{formatMoney(row.balance)}</td></tr>)}
                    <tr className="font-semibold"><td className="py-2 pr-3">{dateText(to)}</td><td className="py-2 pr-3">{t("Closing balance", "Saldo akhir")}</td><td /><td /><td className="py-2 text-right">{formatMoney(book.closing)}</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
