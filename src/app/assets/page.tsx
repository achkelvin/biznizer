"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import {
  accumulatedAt,
  ASSET_CATEGORIES,
  assetCategoryLabels,
  assetStatus,
  createAsset,
  deleteAsset,
  depreciationIn,
  depreciationSchedule,
  disposalResult,
  getAssets,
  LIFE_PRESETS,
  monthEnd,
  setAssetDisposal,
  updateAsset,
  yearlySchedule,
  type AssetCategory,
  type AssetFunding,
  type DepreciationMethod,
  type DisposalAccount,
  type FixedAsset,
} from "@/lib/assets/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";

type Form = { name: string; category: AssetCategory; acquiredOn: string; cost: string; residual: string; life: string; months: string; method: DepreciationMethod; paidFrom: AssetFunding; note: string };
type Disposing = { assetId: string; disposedOn: string; amount: string; to: DisposalAccount };

const emptyForm = (today: string): Form => ({ name: "", category: "equipment", acquiredOn: today, cost: "", residual: "", life: "group1", months: "48", method: "straight_line", paidFrom: "cash", note: "" });

export default function AssetsPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [assets, setAssets] = useState<FixedAsset[]>([]);
  const [today, setToday] = useState("");
  const [form, setForm] = useState<Form>(emptyForm(""));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [disposing, setDisposing] = useState<Disposing | null>(null);
  const [scheduleId, setScheduleId] = useState<string | null>(null);
  const [showGone, setShowGone] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading assets...", "Memuat aset..."));

  const isOwner = role === "owner";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getAssets()]);
      const day = localDateKey(new Date());
      setRole(currentRole);
      setAssets(rows);
      setToday(day);
      setForm((current) => (current.acquiredOn ? current : { ...current, acquiredOn: day }));
      setStatus(message ?? text(`${rows.length} ${rows.length === 1 ? "asset" : "assets"}`, `${rows.length} aset`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load assets.", "Gagal memuat aset."));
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
  const shownDate = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });
  const lifeText = (months: number) => (months % 12 === 0 ? t(`${months / 12} ${months === 12 ? "year" : "years"}`, `${months / 12} tahun`) : t(`${months} months`, `${months} bulan`));
  const methodText = (method: DepreciationMethod) => (method === "straight_line" ? t("straight line", "garis lurus") : t("declining balance", "saldo menurun"));

  async function run(working: Text, done: Text, action: () => Promise<void>) {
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

  const formInput = () => ({
    name: form.name,
    category: form.category,
    acquiredOn: form.acquiredOn,
    cost: form.cost ? parseInput(form.cost) : 0,
    residualValue: form.residual ? parseInput(form.residual) : 0,
    usefulLifeMonths: Number(form.life === "custom" ? form.months : LIFE_PRESETS.find((preset) => preset.key === form.life)?.months ?? form.months),
    method: form.method,
    paidFrom: form.paidFrom,
    note: form.note,
  });

  function startEdit(asset: FixedAsset) {
    setConfirmingDelete(null);
    setDisposing(null);
    setEditingId(asset.id);
    const preset = LIFE_PRESETS.find((row) => row.months === asset.usefulLifeMonths);
    setForm({ name: asset.name, category: asset.category, acquiredOn: asset.acquiredOn, cost: money(asset.cost), residual: money(asset.residualValue), life: preset?.key ?? "custom", months: String(asset.usefulLifeMonths), method: asset.method, paidFrom: asset.paidFrom, note: asset.note });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm(today));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = formInput();
    const name = input.name.trim();
    const saved = editingId
      ? await run(text("Saving asset...", "Menyimpan aset..."), text(`${name} updated; its depreciation was worked out again`, `${name} diperbarui; penyusutannya dihitung ulang`), () => updateAsset(editingId, input))
      : await run(text("Adding asset...", "Menambah aset..."), text(`${name} added`, `${name} ditambahkan`), () => createAsset(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(asset: FixedAsset) {
    setConfirmingDelete(null);
    if (await run(text("Deleting asset...", "Menghapus aset..."), text(`${asset.name} deleted, with its entries in the books`, `${asset.name} dihapus beserta jurnalnya`), () => deleteAsset(asset.id)) && editingId === asset.id) cancelEdit();
  }

  async function handleDispose(event: FormEvent<HTMLFormElement>, asset: FixedAsset) {
    event.preventDefault();
    if (!disposing) return;
    const amount = disposing.amount ? parseInput(disposing.amount) : 0;
    const done = amount > 0 ? text(`${asset.name} sold`, `${asset.name} dijual`) : text(`${asset.name} written off`, `${asset.name} dihapus buku`);
    if (await run(text("Saving...", "Menyimpan..."), done, () => setAssetDisposal(asset, { disposedOn: disposing.disposedOn, amount, to: disposing.to }))) setDisposing(null);
  }

  async function handleUndoDisposal(asset: FixedAsset) {
    await run(text("Taking the sale back...", "Membatalkan penjualan..."), text(`${asset.name} is in use again`, `${asset.name} kembali dipakai`), () => setAssetDisposal(asset, null));
  }

  if (!isOwner) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Fixed assets", "Aset tetap")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Fixed assets are part of the books, which only the owner can see.", "Aset tetap adalah bagian dari pembukuan, yang hanya bisa dilihat pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const thisMonth = today.slice(0, 7);
  const kept = assets.filter((asset) => assetStatus(asset, today) !== "disposed");
  const totals = kept.reduce((sum, asset) => {
    const worn = accumulatedAt(asset, today);
    return { cost: sum.cost + asset.cost, worn: sum.worn + worn, book: sum.book + asset.cost - worn, month: sum.month + depreciationIn(asset, thisMonth) };
  }, { cost: 0, worn: 0, book: 0, month: 0 });
  const goneCount = assets.length - kept.length;
  const shown = showGone ? assets : kept;

  const preview = (() => {
    const input = formInput();
    if (!(input.cost > 0) || !(input.usefulLifeMonths >= 1) || input.residualValue >= input.cost) return null;
    const schedule = depreciationSchedule({ ...input, acquiredOn: input.acquiredOn || today || "2000-01-01", disposedOn: null });
    if (schedule.length === 0) return null;
    return input.method === "straight_line"
      ? t(`About ${formatMoney(schedule[0].amount)} a month for ${lifeText(input.usefulLifeMonths)}, from the month it was bought.`, `Sekitar ${formatMoney(schedule[0].amount)} per bulan selama ${lifeText(input.usefulLifeMonths)}, mulai bulan pembelian.`)
      : t(`${formatMoney(schedule[0].amount)} a month in its first year, less each year after, the rest in the last month.`, `${formatMoney(schedule[0].amount)} per bulan di tahun pertama, makin kecil tiap tahun, sisanya di bulan terakhir.`);
  })();

  const statusLabel = (asset: FixedAsset) => {
    const state = assetStatus(asset, today);
    if (state === "disposed" && asset.disposedOn) return asset.disposalAmount > 0 ? t(`Sold ${shownDate(asset.disposedOn)}`, `Dijual ${shownDate(asset.disposedOn)}`) : t(`Written off ${shownDate(asset.disposedOn)}`, `Dihapus buku ${shownDate(asset.disposedOn)}`);
    if (state === "fully_depreciated") return t("Fully depreciated", "Sudah habis disusutkan");
    return t("In use", "Dipakai");
  };

  function disposalPanel(asset: FixedAsset) {
    if (!disposing || disposing.assetId !== asset.id) return null;
    const amount = disposing.amount ? parseInput(disposing.amount) : 0;
    const result = disposing.disposedOn >= asset.acquiredOn ? disposalResult({ ...asset, disposedOn: disposing.disposedOn, disposalAmount: amount }) : null;
    return (
      <form className="mt-3 rounded-2xl border border-ink/10 bg-white/60 p-4" onSubmit={(event) => void handleDispose(event, asset)}>
        <h3 className="text-sm font-semibold text-ink">{t("Sold or written off", "Dijual atau dihapus buku")}</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block text-xs font-semibold text-muted">{t("Day", "Tanggal")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" min={asset.acquiredOn} required type="date" value={disposing.disposedOn} onChange={(event) => setDisposing({ ...disposing, disposedOn: event.target.value })} /></label>
          <label className="block text-xs font-semibold text-muted">{t("It fetched", "Laku")} ({currency})<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" min="0" placeholder={t("0 for a write-off", "0 jika hapus buku")} step="any" type="number" value={disposing.amount} onChange={(event) => setDisposing({ ...disposing, amount: event.target.value })} /></label>
          <label className="block text-xs font-semibold text-muted">{t("Paid into", "Masuk ke")}<select className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" value={disposing.to} onChange={(event) => setDisposing({ ...disposing, to: event.target.value as DisposalAccount })}><option value="cash">{t("Cash", "Kas")}</option><option value="bank">{t("Bank", "Bank")}</option></select></label>
        </div>
        {result ? (
          <p className={`mt-3 rounded-xl px-3 py-2 text-xs font-semibold ${result.gain >= 0 ? "bg-success-soft text-success" : "bg-danger-soft text-brand-strong"}`}>
            {t(`Worth ${formatMoney(result.bookValue)} in the books then, so a ${result.gain >= 0 ? "gain" : "loss"} of ${formatMoney(Math.abs(result.gain))}. Depreciation stops the month before.`, `Nilai buku saat itu ${formatMoney(result.bookValue)}, jadi ${result.gain >= 0 ? "laba" : "rugi"} ${formatMoney(Math.abs(result.gain))}. Penyusutan berhenti sebulan sebelumnya.`)}
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <button className="primary-btn flex-1 py-2.5 text-sm" disabled={isSaving} type="submit">{amount > 0 ? t("Record the sale", "Catat penjualan") : t("Write it off", "Hapus buku")}</button>
          <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => setDisposing(null)} type="button">{t("Cancel", "Batal")}</button>
        </div>
      </form>
    );
  }

  function schedulePanel(asset: FixedAsset) {
    if (scheduleId !== asset.id) return null;
    const years = yearlySchedule(asset);
    return (
      <div className="mt-3 overflow-x-auto rounded-2xl border border-ink/10 bg-white/60">
        <table className="w-full min-w-[420px] text-sm">
          <thead>
            <tr className="border-b border-ink/10 text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
              <th className="px-3 py-2 text-left" scope="col">{t("Year", "Tahun")}</th>
              <th className="px-3 py-2 text-right" scope="col">{t("Months", "Bulan")}</th>
              <th className="px-3 py-2 text-right" scope="col">{t("Depreciation", "Penyusutan")}</th>
              <th className="px-3 py-2 text-right" scope="col">{t("Worn down", "Akumulasi")}</th>
              <th className="px-3 py-2 text-right" scope="col">{t("Book value", "Nilai buku")}</th>
            </tr>
          </thead>
          <tbody>
            {years.map((row) => (
              <tr className={`border-b border-ink/10 last:border-0 ${row.year === today.slice(0, 4) ? "bg-brand-soft/40" : ""}`} key={row.year}>
                <th className="px-3 py-2 text-left font-semibold" scope="row">{row.year}</th>
                <td className="px-3 py-2 text-right">{row.months}</td>
                <td className="px-3 py-2 text-right">{formatMoney(row.amount)}</td>
                <td className="px-3 py-2 text-right">{formatMoney(row.accumulated)}</td>
                <td className="px-3 py-2 text-right font-semibold">{formatMoney(row.bookValue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const fundingOptions: Array<{ value: AssetFunding; label: string }> = [
    { value: "cash", label: t("Cash", "Kas") },
    { value: "bank", label: t("Bank or transfer", "Bank atau transfer") },
    { value: "owner", label: t("The owner's own money (capital)", "Uang pribadi pemilik (modal)") },
    { value: "opening", label: t("Owned before the books started", "Sudah dimiliki sebelum pembukuan dimulai") },
  ];

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Fixed assets", "Aset tetap")} subtitle={t("Equipment, furniture and vehicles, and their depreciation", "Peralatan, mebel, kendaraan, dan penyusutannya")} right={<Link className="secondary-btn px-3 py-2 text-xs" href="/accounting">{t("The books", "Pembukuan")}</Link>} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Accounting", "Akuntansi")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Fixed assets", "Aset tetap")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("Things the business uses for more than a year, like a filling machine, display cabinets or a laptop. Each one loses value month by month (depreciation), which is a cost in profit and loss. The books record the purchase, depreciation at the end of every month and any sale on their own.", "Barang yang dipakai usaha lebih dari setahun, seperti mesin pengisi, etalase, atau laptop. Nilainya turun tiap bulan (penyusutan), yang menjadi biaya di laba rugi. Pembukuan otomatis mencatat pembelian, penyusutan tiap akhir bulan, dan penjualannya.")}</p>

          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Cost of assets in use", "Harga perolehan")}</p><p className="mt-1 text-xl font-semibold">{formatMoney(totals.cost)}</p></div>
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Worn down so far", "Akumulasi penyusutan")}</p><p className="mt-1 text-xl font-semibold">{formatMoney(totals.worn)}</p></div>
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Book value now", "Nilai buku sekarang")}</p><p className="mt-1 text-xl font-semibold">{formatMoney(totals.book)}</p></div>
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Depreciation this month", "Penyusutan bulan ini")}</p><p className="mt-1 text-xl font-semibold">{formatMoney(totals.month)}</p><p className="mt-1 text-xs text-muted">{today ? t(`Booked on ${shownDate(monthEnd(thisMonth))}`, `Dicatat ${shownDate(monthEnd(thisMonth))}`) : null}</p></div>
          </div>

          {goneCount > 0 ? (
            <label className="mb-3 flex items-center gap-2 text-sm font-semibold text-muted">
              <input checked={showGone} type="checkbox" onChange={(event) => setShowGone(event.target.checked)} />
              {t(`Show sold and written off (${goneCount})`, `Tampilkan yang dijual dan dihapus buku (${goneCount})`)}
            </label>
          ) : null}

          <div className="space-y-3">
            {shown.length === 0 ? <p className="inset-panel p-8 text-sm text-muted">{t("No assets yet. Add one with the form.", "Belum ada aset. Tambahkan lewat formulir.")}</p> : shown.map((asset) => {
              const state = assetStatus(asset, today);
              const worn = state === "disposed" ? disposalResult(asset).accumulated : accumulatedAt(asset, today);
              const perMonth = depreciationIn(asset, thisMonth);
              return (
                <article className={`inset-panel p-4 ${editingId === asset.id ? "ring-2 ring-brand/30" : ""}`} key={asset.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{asset.name}</p>
                      <p className="mt-1 text-xs text-muted">{tx(assetCategoryLabels[asset.category])} · {t(`bought ${shownDate(asset.acquiredOn)}`, `dibeli ${shownDate(asset.acquiredOn)}`)} · {lifeText(asset.usefulLifeMonths)}, {methodText(asset.method)}{asset.residualValue > 0 ? t(` · worth ${formatMoney(asset.residualValue)} at the end`, ` · nilai sisa ${formatMoney(asset.residualValue)}`) : ""}</p>
                    </div>
                    <span className={`pill text-xs ${state === "in_use" ? "bg-success-soft text-success" : "bg-white/70 text-muted"}`}>{statusLabel(asset)}</span>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                    <div><dt className="text-xs text-muted">{t("Cost", "Harga perolehan")}</dt><dd className="font-semibold">{formatMoney(asset.cost)}</dd></div>
                    <div><dt className="text-xs text-muted">{t("This month", "Bulan ini")}</dt><dd className="font-semibold">{perMonth > 0 ? formatMoney(perMonth) : "—"}</dd></div>
                    <div><dt className="text-xs text-muted">{t("Worn down", "Akumulasi")}</dt><dd className="font-semibold">{formatMoney(worn)}</dd></div>
                    <div><dt className="text-xs text-muted">{state === "disposed" ? t("It fetched", "Laku") : t("Book value", "Nilai buku")}</dt><dd className="font-semibold">{formatMoney(state === "disposed" ? asset.disposalAmount : asset.cost - worn)}</dd></div>
                  </dl>
                  <div className="mt-3 flex flex-wrap gap-1">
                    <button aria-expanded={scheduleId === asset.id} className={`${rowActionClass} text-ink hover:bg-white`} onClick={() => setScheduleId(scheduleId === asset.id ? null : asset.id)} type="button">{t("Schedule", "Jadwal")}</button>
                    <button aria-label={t(`Edit ${asset.name}`, `Ubah ${asset.name}`)} className={`${rowActionClass} text-ink hover:bg-white`} onClick={() => startEdit(asset)} type="button">{t("Edit", "Ubah")}</button>
                    {asset.disposedOn ? (
                      <button className={`${rowActionClass} text-ink hover:bg-white`} disabled={isSaving} onClick={() => void handleUndoDisposal(asset)} type="button">{t("Take the sale back", "Batalkan penjualan")}</button>
                    ) : (
                      <button className={`${rowActionClass} bg-brand-soft text-brand-strong hover:bg-white`} onClick={() => { setConfirmingDelete(null); setDisposing({ assetId: asset.id, disposedOn: today, amount: "", to: "cash" }); }} type="button">{t("Sell or write off", "Jual atau hapus buku")}</button>
                    )}
                    {confirmingDelete === asset.id ? (
                      <>
                        <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(asset)} type="button">{t("Confirm delete", "Konfirmasi hapus")}</button>
                        <button className={`${rowActionClass} text-muted hover:bg-white`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                      </>
                    ) : <button aria-label={t(`Delete ${asset.name}`, `Hapus ${asset.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(asset.id)} type="button">{t("Delete", "Hapus")}</button>}
                  </div>
                  {confirmingDelete === asset.id ? <p className="mt-2 text-xs text-muted">{t("Deleting removes the purchase, its depreciation and any sale from the books. To record that it went, use Sell or write off instead.", "Menghapus akan menghilangkan pembelian, penyusutan, dan penjualannya dari pembukuan. Untuk mencatat aset yang sudah tidak ada, pakai Jual atau hapus buku.")}</p> : null}
                  {disposalPanel(asset)}
                  {schedulePanel(asset)}
                </article>
              );
            })}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit asset", "Ubah aset") : t("New asset", "Aset baru")}</h2>
          <div className="mt-5 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" placeholder={t("e.g. Filling machine", "mis. Mesin pengisi parfum")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Type", "Jenis")}
                <select className="input-field" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as AssetCategory })}>
                  {ASSET_CATEGORIES.map((category) => <option key={category} value={category}>{tx(assetCategoryLabels[category])}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Bought on", "Tanggal beli")}
                <input required className="input-field" type="date" value={form.acquiredOn} onChange={(event) => setForm({ ...form, acquiredOn: event.target.value })} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Cost", "Harga perolehan")} ({currency})
                <input required className="input-field" min="0" step="any" type="number" value={form.cost} onChange={(event) => setForm({ ...form, cost: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Worth at the end", "Nilai sisa")} ({currency})
                <input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.residual} onChange={(event) => setForm({ ...form, residual: event.target.value })} />
              </label>
            </div>
            <label className="block text-sm font-semibold text-ink">
              {t("Useful life", "Umur manfaat")}
              <select className="input-field" value={form.life} onChange={(event) => setForm({ ...form, life: event.target.value })}>
                {LIFE_PRESETS.map((preset) => <option key={preset.key} value={preset.key}>{tx(preset.label)}</option>)}
                <option value="custom">{t("Other (in months)", "Lainnya (dalam bulan)")}</option>
              </select>
            </label>
            {form.life === "custom" ? (
              <label className="block text-sm font-semibold text-ink">
                {t("Months", "Bulan")}
                <input required className="input-field" max="600" min="1" step="1" type="number" value={form.months} onChange={(event) => setForm({ ...form, months: event.target.value })} />
              </label>
            ) : null}
            <div className="segmented flex text-sm" role="group" aria-label={t("Depreciation method", "Metode penyusutan")}>
              <button aria-pressed={form.method === "straight_line"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, method: "straight_line" })} type="button">{t("Straight line", "Garis lurus")}</button>
              <button aria-pressed={form.method === "declining_balance"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, method: "declining_balance" })} type="button">{t("Declining balance", "Saldo menurun")}</button>
            </div>
            {preview ? <p className="rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{preview}</p> : null}
            <label className="block text-sm font-semibold text-ink">
              {t("Paid from", "Dibayar dari")}
              <select className="input-field" value={form.paidFrom} onChange={(event) => setForm({ ...form, paidFrom: event.target.value as AssetFunding })}>
                {fundingOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Note (optional)", "Catatan (opsional)")}
              <input className="input-field" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add asset", "Tambah aset")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
          <p className="mt-3 text-xs leading-5 text-muted">{t("The tax groups are a guide to how long things last; check the group with your tax adviser. Depreciation starts in the month it was bought. Changing an asset works its past depreciation out again.", "Kelompok pajak hanya panduan umur manfaat; pastikan kelompoknya dengan konsultan pajak. Penyusutan dimulai di bulan pembelian. Mengubah aset akan menghitung ulang penyusutan sebelumnya.")}</p>
        </form>
      </div>
    </main>
  );
}
