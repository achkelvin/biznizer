"use client";

import { useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { blendedCost, calculateProduction, unitCostsForReceipts, type ProductionInputs, type ReceiptSize } from "@/lib/production/calculator";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { getMaterials, materialKindLabels, type Material, type MaterialKind } from "@/lib/materials/repository";
import { completeProductionBatch, createProductionBatch, deleteProductionBatch, getProductionBatches, setProductionBatchStatus, type ProductionBatch } from "@/lib/production/repository";
import { text, useLocale, type Text } from "@/lib/locale";

const initialInputs: ProductionInputs = { name: "New production batch", numScents: 1, qty30: 30, qty10: 20, concentration: 18, buffer: 10, topPct: 20, heartPct: 50, basePct: 30, oilCostPerMl: 1500, alcoholCostPerL: 150000, bottle30Cost: 9000, bottle10Cost: 4000, labelCost: 1500, boxCost: 5000, packagingBuffer: 15, toolsCost: 200000, includeTools: true };

type NumericKey = Exclude<keyof ProductionInputs, "name" | "includeTools">;
const numericFields: Array<{ key: NumericKey; label: string; idLabel: string; suffix: string }> = [
  { key: "numScents", label: "Number of scents", idLabel: "Jumlah aroma", suffix: "scents" }, { key: "qty30", label: "30ml bottles per scent", idLabel: "Botol 30ml per aroma", suffix: "units" }, { key: "qty10", label: "10ml sample bottles", idLabel: "Botol sampel 10ml", suffix: "units" }, { key: "concentration", label: "Fragrance concentration", idLabel: "Konsentrasi fragrance", suffix: "%" }, { key: "buffer", label: "Liquid buffer", idLabel: "Buffer cairan", suffix: "%" }, { key: "topPct", label: "Top notes", idLabel: "Top notes", suffix: "% oil" }, { key: "heartPct", label: "Heart notes", idLabel: "Heart notes", suffix: "% oil" }, { key: "basePct", label: "Base notes", idLabel: "Base notes", suffix: "% oil" }, { key: "oilCostPerMl", label: "Oil cost per ml", idLabel: "Biaya minyak per ml", suffix: "money / ml" }, { key: "alcoholCostPerL", label: "Alcohol cost per liter", idLabel: "Biaya alkohol per liter", suffix: "money / L" }, { key: "bottle30Cost", label: "30ml bottle + sprayer", idLabel: "Botol 30ml + sprayer", suffix: "money / unit" }, { key: "bottle10Cost", label: "10ml sample vial", idLabel: "Vial sampel 10ml", suffix: "money / unit" }, { key: "labelCost", label: "Label set", idLabel: "Set label", suffix: "money / unit" }, { key: "boxCost", label: "Outer box", idLabel: "Kotak luar", suffix: "money / unit" }, { key: "packagingBuffer", label: "Packaging buffer", idLabel: "Buffer kemasan", suffix: "%" }, { key: "toolsCost", label: "One-time tools", idLabel: "Peralatan satu kali", suffix: "money" },
];

function volume(value: number) { return value >= 1000 ? `${(value / 1000).toFixed(2)} L` : `${Math.round(value)} ml`; }

// Both language versions, for messages kept in state and for the unit labels beside inputs.
const statusNames: Record<ProductionBatch["status"], Text> = { planned: text("Planned", "Direncanakan"), completed: text("Completed", "Selesai"), cancelled: text("Cancelled", "Dibatalkan") };
const suffixNames: Record<string, Text> = { scents: text("scents", "aroma"), units: text("units", "unit"), "% oil": text("% oil", "% minyak") };

type ConsumptionDraft = { kind: MaterialKind; required: number; materialId: string; quantity: string };
type ReceiptDraft = { key: string; productId: string; quantity: string; size: ReceiptSize };

/** Finishing a batch: pick which materials it used and which products the finished bottles go to. */
function FinishBatchPanel({ batch, onCancel, onDone }: { batch: ProductionBatch; onCancel: () => void; onDone: (message: Text) => void }) {
  const { locale, formatMoney, t, tx } = useLocale();
  const [materials, setMaterials] = useState<Material[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [consumptions, setConsumptions] = useState<ConsumptionDraft[]>([]);
  const [receipts, setReceipts] = useState<ReceiptDraft[]>([]);
  const [error, setError] = useState<Text | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // On by default: finishing a batch is when a product's real cost becomes known.
  const [updateCosts, setUpdateCosts] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([getMaterials(), refreshCatalog()]).then(([materialRows, productRows]) => {
      if (!active) return;
      setMaterials(materialRows);
      setProducts(productRows);
      const needs = Object.entries(batch.requirements ?? {}).filter(([, amount]) => (amount ?? 0) > 0) as Array<[MaterialKind, number]>;
      // Liquids keep two decimals; pieces are whole numbers.
      setConsumptions(needs.map(([kind, required]) => ({ kind, required, materialId: materialRows.find((material) => material.kind === kind)?.id ?? "", quantity: String(kind === "oil" || kind === "alcohol" ? Math.round(required * 100) / 100 : Math.ceil(required)) })));
      const plan = batch.plan;
      const rows: ReceiptDraft[] = [];
      for (let scent = 0; scent < (plan?.numScents ?? 1); scent += 1) {
        if (plan?.qty30) rows.push({ key: `${scent}-30`, productId: "", quantity: String(plan.qty30), size: 30 });
        if (plan?.qty10) rows.push({ key: `${scent}-10`, productId: "", quantity: String(plan.qty10), size: 10 });
      }
      setReceipts(rows.length > 0 ? rows : [{ key: "0", productId: "", quantity: String(batch.totalUnits), size: 30 }]);
    }).catch((loadError: unknown) => { if (active) setError(loadError instanceof Error ? text(loadError.message) : text("Could not load materials.", "Gagal memuat bahan.")); });
    return () => { active = false; };
  }, [batch]);

  const amount = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const updateConsumption = (index: number, patch: Partial<ConsumptionDraft>) => setConsumptions((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  const updateReceipt = (index: number, patch: Partial<ReceiptDraft>) => setReceipts((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  const units = receipts.reduce((sum, row) => sum + (row.productId ? Number(row.quantity) || 0 : 0), 0);

  // What one line of materials cost: taken from stock at its average cost, or the batch plan when not taken from stock.
  const lineCost = (row: ConsumptionDraft) => {
    const material = materials.find((item) => item.id === row.materialId);
    return material ? (Number(row.quantity) || 0) * material.avgCost : batch.plannedCosts?.[row.kind] ?? 0;
  };
  const kindCosts: Partial<Record<MaterialKind, number>> = {};
  for (const row of consumptions) kindCosts[row.kind] = (kindCosts[row.kind] ?? 0) + lineCost(row);
  const unitCosts = unitCostsForReceipts(kindCosts, receipts.map((row) => ({ size: row.size, quantity: row.productId ? Number(row.quantity) || 0 : 0 })));

  async function finish() {
    setIsSaving(true);
    setError(null);
    try {
      await completeProductionBatch(batch.id, consumptions.map((row) => ({ materialId: row.materialId, quantity: Number(row.quantity) || 0 })), receipts.map((row, index) => ({ productId: row.productId, quantity: Number(row.quantity) || 0, unitCost: updateCosts ? Math.round((unitCosts[index] ?? 0) * 100) / 100 : undefined })));
      onDone(updateCosts ? text(`${batch.name} finished: ${units} units added to stock, product costs updated.`, `${batch.name} selesai: ${units} unit masuk stok, HPP produk diperbarui.`) : text(`${batch.name} finished: ${units} units added to stock.`, `${batch.name} selesai: ${units} unit masuk stok.`));
    } catch (finishError) {
      setError(finishError instanceof Error ? text(finishError.message) : text("Could not finish the batch.", "Gagal menyelesaikan batch."));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="surface mt-4 p-5 sm:p-6">
      <h3 className="text-xl font-semibold">{t(`Finish ${batch.name}`, `Selesaikan ${batch.name}`)}</h3>
      <p className="mt-1 text-sm text-muted">{t("Takes the materials out of stock and adds the finished bottles to product stock, in one step. This cannot be undone from here.", "Mengurangi stok bahan dan menambah botol jadi ke stok produk sekaligus. Langkah ini tidak bisa dibatalkan dari sini.")}</p>

      <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{t("Materials used", "Bahan terpakai")}</p>
          {consumptions.length === 0 ? <p className="mt-3 text-sm text-muted">{t("This batch has no saved material needs. Only stock will be added.", "Batch ini tidak menyimpan kebutuhan bahan. Hanya stok produk yang ditambah.")}</p> : (
            <div className="mt-3 space-y-3">
              {consumptions.map((row, index) => {
                const material = materials.find((item) => item.id === row.materialId);
                const short = material && material.stock < (Number(row.quantity) || 0);
                return (
                  <div className="inset-panel p-3" key={row.kind}>
                    <p className="text-sm font-semibold">{tx(materialKindLabels[row.kind])} <span className="font-normal text-muted">· {t("plan", "rencana")} {amount(row.required)} {row.kind === "oil" || row.kind === "alcohol" ? "ml" : "pcs"}</span></p>
                    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_110px] gap-2">
                      <select aria-label={t(`Material for ${materialKindLabels[row.kind].en}`, `Bahan untuk ${materialKindLabels[row.kind].id}`)} className="field min-w-0 px-2 py-2 text-sm outline-none" value={row.materialId} onChange={(event) => updateConsumption(index, { materialId: event.target.value })}>
                        <option value="">{t("Don't take from stock", "Jangan kurangi stok")}</option>
                        {[...materials].sort((left, right) => Number(right.kind === row.kind) - Number(left.kind === row.kind)).map((item) => <option key={item.id} value={item.id}>{item.name} · {amount(item.stock)} {item.unit}</option>)}
                      </select>
                      <input aria-label={t("Quantity used", "Jumlah terpakai")} className="field min-w-0 px-2 py-2 text-sm outline-none" disabled={!row.materialId} min="0" step="any" type="number" value={row.quantity} onChange={(event) => updateConsumption(index, { quantity: event.target.value })} />
                    </div>
                        <p className="mt-1 text-xs text-muted">{t("Cost", "Biaya")} {formatMoney(lineCost(row))}{material ? "" : t(" (from the batch plan)", " (dari rencana batch)")}</p>
                {short ? <p className="mt-1 text-xs font-semibold text-brand-strong">{t(`Only ${amount(material.stock)} ${material.unit} in stock.`, `Stok hanya ${amount(material.stock)} ${material.unit}.`)}</p> : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{t("Finished bottles to stock", "Botol jadi ke stok")}</p>
          <div className="mt-3 space-y-2">
            {receipts.map((row, index) => {
              const product = products.find((item) => item.id === row.productId);
              const received = Number(row.quantity) || 0;
              return (
              <div key={row.key}>
              <div className="grid grid-cols-[minmax(0,1fr)_76px_72px_32px] gap-2">
                <select aria-label={t("Product", "Produk")} className="field min-w-0 px-2 py-2 text-sm outline-none" value={row.productId} onChange={(event) => updateReceipt(index, { productId: event.target.value })}>
                  <option value="">{t("Choose product", "Pilih produk")}</option>
                  {products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
                </select>
                <select aria-label={t("Bottle size", "Ukuran botol")} className="field min-w-0 px-2 py-2 text-sm outline-none" value={row.size} onChange={(event) => updateReceipt(index, { size: Number(event.target.value) as ReceiptSize })}>
                  <option value={30}>30ml</option>
                  <option value={10}>10ml</option>
                </select>
                <input aria-label={t("Units", "Unit")} className="field min-w-0 px-2 py-2 text-sm outline-none" min="0" step="1" type="number" value={row.quantity} onChange={(event) => updateReceipt(index, { quantity: event.target.value })} />
                <button aria-label={t("Remove row", "Hapus baris")} className="field text-brand-strong" onClick={() => setReceipts((current) => current.filter((_, rowIndex) => rowIndex !== index))} type="button">×</button>
              </div>
              {updateCosts && product && received > 0 ? <p className="mt-1 text-xs text-muted">HPP {formatMoney(unitCosts[index] ?? 0)} / {t("bottle", "botol")} · {t("product cost", "HPP produk")} {formatMoney(product.cost ?? 0)} → <strong className="text-ink">{formatMoney(blendedCost(product.cost ?? 0, product.stock, received, unitCosts[index] ?? 0))}</strong></p> : null}
              </div>
              );
            })}
          </div>
          <button className="mt-2 rounded-lg bg-white/60 px-3 py-2 text-xs font-semibold text-brand-strong" onClick={() => setReceipts((current) => [...current, { key: crypto.randomUUID(), productId: "", quantity: "", size: 30 }])} type="button">+ {t("Add product", "Tambah produk")}</button>
          <p className="mt-3 text-sm text-muted">{t(`${units} units will be added to stock.`, `${units} unit akan masuk stok.`)}</p>
          <label className="mt-4 flex items-start gap-3 text-sm font-semibold text-ink">
            <input checked={updateCosts} className="mt-1" type="checkbox" onChange={(event) => setUpdateCosts(event.target.checked)} />
            <span>{t("Update each product's cost (HPP) from this batch", "Perbarui HPP tiap produk dari batch ini")}<span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("Liquid is shared by volume; 30ml bottles and boxes go to 30ml bottles, vials to 10ml, labels to every bottle. The new cost is averaged with the stock already on hand. One-time tools are left out.", "Cairan dibagi menurut volume; botol 30ml dan kotak ke botol 30ml, vial ke 10ml, label ke semua botol. HPP baru dirata-rata dengan stok yang sudah ada. Peralatan satu kali tidak dihitung.")}</span></span>
          </label>
        </div>
      </div>

      {error ? <p className="mt-4 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{tx(error)}</p> : null}
      <div className="mt-5 flex flex-wrap gap-2">
        <button className="primary-btn px-5 py-3" disabled={isSaving} onClick={() => void finish()} type="button">{isSaving ? t("Finishing...", "Memproses...") : t("Finish batch", "Selesaikan batch")}</button>
        <button className="secondary-btn px-5 py-3" onClick={onCancel} type="button">{t("Cancel", "Batal")}</button>
      </div>
    </div>
  );
}

export default function ProductionPage() {
  const { language, currency, formatMoney, convertInput, parseInput, formatDate, t, tx } = useLocale();
  const [inputs, setInputs] = useState(initialInputs);
  const [batches, setBatches] = useState<ProductionBatch[]>([]);
  const [status, setStatus] = useState<Text>(text(""));
  // Delete asks twice: the first click arms the row, the second deletes.
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  // The batch being finished (materials used, bottles added to stock), or null.
  const [finishing, setFinishing] = useState<ProductionBatch | null>(null);
  const results = useMemo(() => calculateProduction(inputs), [inputs]);
  const updateNumber = (key: NumericKey, value: string) => setInputs((current) => ({ ...current, [key]: key.includes("Cost") || ["oilCostPerMl", "alcoholCostPerL", "bottle30Cost", "bottle10Cost", "labelCost", "boxCost", "toolsCost"].includes(key) ? parseInput(value) : Number(value) || 0 }));

  async function loadBatches() { try { setBatches(await getProductionBatches()); } catch (error) { setStatus(error instanceof Error ? text(error.message) : text("Could not load production log.", "Gagal memuat log produksi.")); } }
  useEffect(() => { const task = window.setTimeout(() => void loadBatches(), 0); return () => window.clearTimeout(task); }, []);
  async function saveBatch() { try { setStatus(text("Saving batch...", "Menyimpan batch...")); await createProductionBatch(inputs, results); await loadBatches(); setStatus(text("Production batch saved.", "Batch produksi tersimpan.")); } catch (error) { setStatus(error instanceof Error ? text(error.message) : text("Could not save production batch.", "Gagal menyimpan batch produksi.")); } }
  async function changeStatus(batch: ProductionBatch, next: ProductionBatch["status"]) { if (next === "completed") { setFinishing(batch); return; } try { await setProductionBatchStatus(batch.id, next); await loadBatches(); setStatus(text(`${batch.name} marked ${statusNames[next].en.toLowerCase()}.`, `${batch.name} ditandai ${statusNames[next].id.toLowerCase()}.`)); } catch (error) { setStatus(error instanceof Error ? text(error.message) : text("Could not update the batch.", "Gagal memperbarui batch.")); } }
  async function removeBatch(batch: ProductionBatch) { setConfirmingDelete(null); try { await deleteProductionBatch(batch.id); await loadBatches(); setStatus(text(`${batch.name} deleted.`, `${batch.name} dihapus.`)); } catch (error) { setStatus(error instanceof Error ? text(error.message) : text("Could not delete the batch.", "Gagal menghapus batch.")); } }
  const label = (field: typeof numericFields[number]) => language === "id" ? field.idLabel : field.label;
  const suffixLabel = (suffix: string) => tx(suffixNames[suffix] ?? text(suffix));
  const moneyInput = (field: typeof numericFields[number]) => field.suffix.startsWith("money");

  return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={language === "id" ? "Produksi parfum" : "Perfume production"} subtitle={language === "id" ? "Rencanakan batch dan biayanya" : "Plan batches and track their cost"} /><div className="mx-auto grid grid-cols-1 max-w-7xl gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_400px]"><section><div className="mb-6"><p className="text-sm text-muted">{language === "id" ? "Perencanaan batch" : "Batch planning"}</p><h2 className="mt-1 text-3xl font-semibold tracking-tight">{language === "id" ? "Siapkan produksi" : "Plan a production run"}</h2></div><label className="mb-4 block surface p-4 text-sm font-semibold">{language === "id" ? "Nama batch" : "Batch name"}<input className="field mt-2 w-full px-3 py-3 font-normal outline-none" value={inputs.name} onChange={(event) => setInputs({ ...inputs, name: event.target.value })} /></label><div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{numericFields.map((field) => <label className="surface p-4 text-sm font-semibold" key={field.key}>{label(field)}<div className="mt-2 flex items-center field"><input className="min-w-0 flex-1 bg-transparent px-3 py-3 font-normal outline-none" min="0" step={moneyInput(field) ? "0.01" : "1"} type="number" value={moneyInput(field) ? convertInput(inputs[field.key]).toFixed(currency === "IDR" ? 0 : 2) : inputs[field.key]} onChange={(event) => updateNumber(field.key, event.target.value)} /><span className="px-3 text-xs text-muted">{moneyInput(field) ? currency : suffixLabel(field.suffix)}</span></div></label>)}</div><label className="mt-4 flex items-center gap-3 surface p-4 text-sm font-semibold"><input checked={inputs.includeTools} onChange={(event) => setInputs({ ...inputs, includeTools: event.target.checked })} type="checkbox" />{language === "id" ? "Masukkan biaya peralatan satu kali" : "Include one-time tools"}</label></section><aside className="h-fit surface-dark p-6 text-on-dark xl:sticky xl:top-24"><p className="text-xs font-bold uppercase tracking-[0.2em] text-peach">{language === "id" ? "Hasil produksi" : "Production output"}</p>{results.splitTotal !== 100 ? <p className="mt-4 rounded-xl border border-[#d9896a] bg-[#6f3d32] p-3 text-xs">{language === "id" ? `Pyramid harus 100% (sekarang ${results.splitTotal}%).` : `Note pyramid must equal 100% (currently ${results.splitTotal}%).`}</p> : null}<div className="mt-5 grid grid-cols-2 gap-3"><div className="rounded-2xl border border-white/15 bg-white/5 p-4"><p className="text-xs text-on-dark-muted">{language === "id" ? "Total unit" : "Total units"}</p><p className="mt-2 text-2xl font-semibold">{results.totalUnits}</p></div><div className="rounded-2xl border border-white/15 bg-white/5 p-4"><p className="text-xs text-on-dark-muted">{language === "id" ? "Biaya / unit" : "Cost / unit"}</p><p className="mt-2 text-2xl font-semibold">{formatMoney(results.averageCostPerUnit)}</p></div></div><div className="mt-6 space-y-2 border-t border-white/15 pt-5 text-sm text-on-dark-muted"><div className="flex justify-between"><span>{language === "id" ? "Cairan" : "Liquid"}</span><span>{volume(results.totalLiquidBuffered)}</span></div><div className="flex justify-between"><span>{language === "id" ? "Minyak fragrance" : "Fragrance oil"}</span><span>{volume(results.totalOil)}</span></div><div className="flex justify-between"><span>{language === "id" ? "Alkohol" : "Alcohol"}</span><span>{volume(results.totalAlcohol)}</span></div><div className="flex justify-between"><span>{language === "id" ? "Botol 30ml" : "30ml bottles"}</span><span>{results.bottles30Needed}</span></div><div className="flex justify-between"><span>{language === "id" ? "Vial 10ml" : "10ml vials"}</span><span>{results.bottles10Needed}</span></div><div className="flex justify-between border-t border-white/15 pt-3 font-semibold text-on-dark"><span>{language === "id" ? "Total biaya" : "Total cost"}</span><span>{formatMoney(results.grandTotal)}</span></div></div><button className="mt-6 w-full rounded-xl bg-peach px-5 py-4 text-sm font-bold text-ink hover:bg-paper disabled:opacity-50" disabled={results.splitTotal !== 100 || !inputs.name.trim()} onClick={() => void saveBatch()} type="button">{language === "id" ? "Simpan batch" : "Save batch"}</button><p className="mt-3 text-center text-xs text-on-dark-muted">{tx(status)}</p></aside><section className="xl:col-span-2"><div className="mb-4 flex items-end justify-between"><div><p className="text-sm text-muted">{language === "id" ? "Riwayat produksi" : "Production log"}</p><h2 className="mt-1 text-2xl font-semibold">{language === "id" ? "Batch tersimpan" : "Saved batches"}</h2></div></div><div className="surface overflow-x-auto"><div className="min-w-[560px]"><div className="grid grid-cols-[minmax(0,1fr)_130px_110px_130px] gap-3 border-b border-ink/10 px-5 py-3 text-xs font-bold uppercase tracking-[0.14em] text-muted"><span>{language === "id" ? "Batch" : "Batch"}</span><span>Status</span><span className="text-right">{language === "id" ? "Biaya" : "Cost"}</span><span className="text-right">{language === "id" ? "Aksi" : "Actions"}</span></div>{batches.length === 0 ? <p className="p-8 text-sm text-muted">{language === "id" ? "Belum ada batch tersimpan." : "No production batches saved yet."}</p> : batches.map((batch) => <div className="grid grid-cols-[minmax(0,1fr)_130px_110px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0" key={batch.id}><div className="min-w-0"><p className="truncate font-semibold">{batch.name}</p><p className="text-xs text-muted">{batch.totalUnits} {t("units", "unit")} · {formatDate(batch.createdAt)}</p></div><select aria-label={`Status of ${batch.name}`} className="field px-2 py-1.5 text-sm capitalize outline-none disabled:opacity-70" disabled={batch.status === "completed"} title={batch.status === "completed" ? t("Stock has been moved for this batch, so it stays completed.", "Stok batch ini sudah dipindahkan, jadi tetap selesai.") : undefined} value={batch.status} onChange={(event) => void changeStatus(batch, event.target.value as ProductionBatch["status"])}><option value="planned">{language === "id" ? "Direncanakan" : "Planned"}</option><option disabled={batch.status === "cancelled"} value="completed">{batch.status === "planned" ? (language === "id" ? "Selesaikan..." : "Finish...") : language === "id" ? "Selesai" : "Completed"}</option><option value="cancelled">{language === "id" ? "Dibatalkan" : "Cancelled"}</option></select><span className="text-right font-semibold">{formatMoney(batch.totalCost)}</span><div className="flex justify-end gap-1">{confirmingDelete === batch.id ? <><button className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition bg-brand-strong text-white hover:bg-ink" onClick={() => void removeBatch(batch)} type="button">{language === "id" ? "Ya" : "Confirm"}</button><button className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition text-muted hover:bg-white/70" onClick={() => setConfirmingDelete(null)} type="button">{language === "id" ? "Batal" : "Cancel"}</button></> : <button aria-label={`Delete ${batch.name}`} className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition text-brand-strong hover:bg-danger-soft" onClick={() => setConfirmingDelete(batch.id)} type="button">{language === "id" ? "Hapus" : "Delete"}</button>}</div></div>)}</div></div>{finishing ? <FinishBatchPanel batch={finishing} key={finishing.id} onCancel={() => setFinishing(null)} onDone={(message) => { setFinishing(null); setStatus(message); void loadBatches(); }} /> : null}{tx(status) ? <p aria-live="polite" className="mt-3 text-sm text-muted">{tx(status)}</p> : null}</section></div></main>;
}
